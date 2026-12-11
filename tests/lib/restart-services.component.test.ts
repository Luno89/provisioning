import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';
import { freshPlaces } from './fresh-places.js';

const RESTART = resolve(import.meta.dirname, '..', '..', 'scripts', 'root-node', 'koala-restart-services.sh');

interface Unit { active: boolean; restarts?: { fails: string; then: string } }

const SYSTEMCTL = `#!/usr/bin/env bash
echo "$*" >> "$UNITS/asked"
unit="\${@: -1}"
case "$1" in
  show)
    case "$2 $3" in
      "-p RefuseManualStop") echo no ;;
      "-p ActiveState") cat "$UNITS/$unit.state" ;;
      "-p Result") cat "$UNITS/$unit.result" 2>/dev/null || echo success ;;
    esac ;;
  is-active) [ "$(cat "$UNITS/$unit.state")" = active ] ;;
  try-restart)
    if [ -f "$UNITS/$unit.fails" ]; then
      cat "$UNITS/$unit.fails" >&2
      cp "$UNITS/$unit.then" "$UNITS/$unit.state"
      echo exit-code > "$UNITS/$unit.result"
      exit 1
    fi ;;
esac
`;

describe('restarting what a security update left on old libraries', () => {
  const place = freshPlaces('koala-restart-');

  const restarting = (units: Record<string, Unit>) => {
    const dir = place();
    const bin = join(dir, 'bin');
    const stubs: Record<string, string> = {
      'needs-restarting': `#!/usr/bin/env bash\nprintf '%s\\n' ${Object.keys(units).map((name) => `'${name}'`).join(' ')} ''\n`,
      systemctl: SYSTEMCTL,
    };
    mkdirSync(bin);
    for (const [name, body] of Object.entries(stubs)) {
      writeFileSync(join(bin, name), body);
      chmodSync(join(bin, name), 0o755);
    }
    for (const [name, unit] of Object.entries(units)) {
      writeFileSync(join(dir, `${name}.state`), unit.active ? 'active\n' : 'inactive\n');
      if (unit.restarts) {
        writeFileSync(join(dir, `${name}.fails`), `${unit.restarts.fails}\n`);
        writeFileSync(join(dir, `${name}.then`), `${unit.restarts.then}\n`);
      }
    }
    writeFileSync(join(dir, 'asked'), '');
    const ran = spawnScript(RESTART, [], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, UNITS: dir } });
    return { ...ran, asked: readFileSync(join(dir, 'asked'), 'utf8') };
  };

  it('fails, naming each unit that did not come back and what systemd says of it, after restarting the rest', () => {
    const ran = restarting({
      'sshd.service': { active: true, restarts: { fails: 'Job for sshd.service failed because the control process exited with error code.', then: 'failed' } },
      'chronyd.service': { active: true },
      'docker.service': { active: true },
    });
    expect(ran.status, `${ran.stdout}${ran.stderr}`).not.toBe(0);
    expect(ran.stderr).toContain('sshd.service did not restart: Job for sshd.service failed because the control process exited with error code.');
    expect(ran.stderr).toContain('sshd.service is failed (exit-code)');
    expect(`${ran.stdout}${ran.stderr}`).not.toMatch(/sshd\.service.*next reboot/);
    expect(ran.asked).toContain('try-restart chronyd.service');
    expect(ran.asked).not.toContain('try-restart docker.service');
  });

  it('leaves a unit that is not running as it is, saying so, and restarts the rest', () => {
    const ran = restarting({ 'atd.service': { active: false }, 'chronyd.service': { active: true } });
    expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0);
    expect(ran.stdout).toContain('atd.service is not running (inactive), so it is left as it is and takes the new libraries when it next starts');
    expect(ran.asked).not.toContain('try-restart atd.service');
    expect(ran.asked).toContain('try-restart chronyd.service');
  });
});
