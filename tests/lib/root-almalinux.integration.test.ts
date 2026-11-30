import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';

const SCRIPT = new URL('../../scripts/root-node/almalinux.sh', import.meta.url).pathname;
const dirs: string[] = [];

function check(osRelease: string, selinux: string) {
  const dir = mkdtempSync(join(tmpdir(), 'root-almalinux-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'getenforce'), `#!/usr/bin/env bash\necho ${selinux}\n`);
  chmodSync(join(dir, 'getenforce'), 0o755);
  writeFileSync(join(dir, 'os-release'), osRelease);
  const ran = spawnScript(SCRIPT, [join(dir, 'os-release')], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  return { code: ran.status, said: `${ran.stdout}${ran.stderr}` };
}

const ALMALINUX_10 = 'NAME="AlmaLinux"\nVERSION="10.3 (Mauve Lion)"\nID="almalinux"\nID_LIKE="rhel centos fedora"\nVERSION_ID="10.3"\nPRETTY_NAME="AlmaLinux 10.3 (Mauve Lion)"\n';

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the system root is installed on', () => {
  it('is AlmaLinux 10 with SELinux enforcing', () => {
    const ran = check(ALMALINUX_10, 'Enforcing');
    expect(ran.code).toBe(0);
    expect(ran.said.trim()).toBe('AlmaLinux 10.3 (Mauve Lion), SELinux enforcing');
  });

  it('refuses Ubuntu, naming what it found and what to install', () => {
    const ran = check('NAME="Ubuntu"\nVERSION_ID="22.04"\nID=ubuntu\nPRETTY_NAME="Ubuntu 22.04.5 LTS"\n', 'Enforcing');
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('Root runs on AlmaLinux 10 only, and this is Ubuntu 22.04.5 LTS: install AlmaLinux 10 on the server and run this again. Nothing was changed.');
  });

  it('refuses another AlmaLinux release', () => {
    const ran = check('ID="almalinux"\nVERSION_ID="9.6"\nPRETTY_NAME="AlmaLinux 9.6 (Sage Margay)"\n', 'Enforcing');
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('and this is AlmaLinux 9.6 (Sage Margay)');
  });

  it('refuses SELinux that is not enforcing, and never changes it', () => {
    const ran = check(ALMALINUX_10, 'Permissive');
    expect(ran.code).toBe(1);
    expect(ran.said).toContain('SELinux is Permissive, and root runs with it enforcing: set SELINUX=enforcing in /etc/selinux/config, reboot, and run this again. Nothing was changed.');
  });

  it('refuses when it cannot read which system this is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'root-almalinux-'));
    dirs.push(dir);
    const ran = spawnScript(SCRIPT, [join(dir, 'missing')], { encoding: 'utf8' });
    expect(ran.status).toBe(1);
    expect(`${ran.stdout}${ran.stderr}`).toContain(`${join(dir, 'missing')} cannot be read, so which system this is is unknown: root runs on AlmaLinux 10 only. Nothing was changed.`);
  });
});
