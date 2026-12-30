import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const OWN_GROUP = new URL('./own-group.ts', import.meta.url).href;
const TSX = import.meta.resolve('tsx');
const folders: string[] = [];

afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function standIn(folder: string, name: string, script: string): void {
  writeFileSync(join(folder, name), `#!/bin/bash\n${script}\n`);
  chmodSync(join(folder, name), 0o755);
}

function computer(systemdRun: string): { soak: string; env: NodeJS.ProcessEnv } {
  const folder = mkdtempSync(join(tmpdir(), 'koala-own-group-'));
  folders.push(folder);
  standIn(folder, 'systemctl', 'case "${KOALA_TEST_CGROUP}" in *koala-soak-*) echo kill ;; *) echo auto ;; esac');
  standIn(folder, 'systemd-run', systemdRun);
  const soak = join(folder, 'soak.mts');
  writeFileSync(soak, `
    import { inItsOwnGroup } from ${JSON.stringify(OWN_GROUP)};
    await inItsOwnGroup({ cgroup: () => process.env.KOALA_TEST_CGROUP });
    process.on('SIGINT', () => { console.log('its VMs are cleaned up'); process.exit(130); });
    setInterval(() => {}, 1000);
    console.log('soaking as ' + process.pid + ' with ' + process.argv.slice(2).join(' '));
  `);
  return { soak, env: { PATH: `${folder}:/usr/bin:/bin`, KOALA_TEST_CGROUP: '0::/user.slice/app.slice/terminal.scope' } };
}

const MAKES_THE_GROUP = 'for arg in "$@"; do shift; case "$arg" in --unit=*) unit="${arg#--unit=}" ;; --) break ;; esac; done\nKOALA_TEST_CGROUP="0::/user.slice/app.slice/${unit}" exec "$@"';

describe('a soak that puts itself in a group of its own', () => {
  it('stays the process it was started as, so Ctrl-C reaches it and it cleans up its VMs', async () => {
    const { soak, env } = computer(MAKES_THE_GROUP);
    const started = spawn(process.execPath, ['--import', TSX, soak, '--stop-at-first'], { env, cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] });
    let said = '';
    started.stdout.setEncoding('utf8');
    started.stdout.on('data', (chunk: string) => {
      said += chunk;
      if (chunk.includes('soaking as')) started.kill('SIGINT');
    });
    const [code] = await once(started, 'close') as [number | null];
    expect(said).toContain(`soaking as ${started.pid} with --stop-at-first`);
    expect(said).toContain('its VMs are cleaned up');
    expect(code).toBe(130);
  });

  it('never soaks when systemd cannot make the group, and ends failing with systemd\'s reason', async () => {
    const { soak, env } = computer('echo "Failed to start transient scope unit: refused here" >&2; exit 1');
    const started = spawn(process.execPath, ['--import', TSX, soak], { env, cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    for (const stream of [started.stdout, started.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => { said += chunk; });
    const [code] = await once(started, 'close') as [number | null];
    expect(code).toBe(1);
    expect(said).toContain('refused here');
    expect(said).not.toContain('soaking as');
  });
});
