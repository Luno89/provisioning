import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const HELPER = new URL('../../scripts/root-node/recovery-kit.sh', import.meta.url).pathname;
const RESTORE = new URL('../../scripts/root-node/restore.sh', import.meta.url).pathname;
const scratch = scratchFolders();

const KIT = {
  format: 'koala-recovery-kit',
  version: 1,
  domain: 'nowrinkles.dev',
  release: 'v2026.12.10',
  madeAt: '2026-12-11T10:05:00.000Z',
  settings: { DATA_KEY: 'the-data-key', PAYLOAD_KEY: 'the-payload-key' },
  backup: { BACKUP_REPOSITORY: 's3:https://s3.gra.io.cloud.ovh.net/koala-backups-root-1', BACKUP_PASSWORD: 'never-printed-password', AWS_ACCESS_KEY_ID: 'access-1', AWS_SECRET_ACCESS_KEY: 'never-printed-secret' },
};

function helper(dir: string, body: string) {
  const wrapper = join(dir, 'run.sh');
  executable(wrapper, `#!/usr/bin/env bash\nset -euo pipefail\n. "${HELPER}"\n${body}\n`);
  return spawnScript(wrapper, [], { encoding: 'utf8', env: process.env });
}

const kitIn = (dir: string, kit: unknown = KIT): string => {
  const file = join(dir, 'kit.json');
  writeFileSync(file, JSON.stringify(kit));
  return file;
};

describe('restoring root from its recovery kit', () => {
  it('writes the kit\'s backup settings into root\'s own backup env, readable by root alone, printing none of them', () => {
    const dir = scratch('recovery-kit-');
    const target = join(dir, 'backup.env');
    const ran = helper(dir, `kit_backup_env "${kitIn(dir)}" "${target}"`);
    expect(ran.status, ran.stderr).toBe(0);
    expect(readFileSync(target, 'utf8')).toBe(`${Object.entries(KIT.backup).map(([name, value]) => `${name}=${value}`).join('\n')}\n`);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(`${ran.stdout}${ran.stderr}`).not.toMatch(/never-printed/);
  });

  it('refuses a file that is not a recovery kit of a version it reads, or one without backup settings', () => {
    const dir = scratch('recovery-kit-');
    const target = join(dir, 'backup.env');
    const wrong = helper(dir, `kit_backup_env "${kitIn(dir, { ...KIT, version: 2 })}" "${target}"`);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toMatch(/not a Koala recovery kit this restore reads \(koala-recovery-kit, version 1\)/);
    const none = helper(dir, `kit_backup_env "${kitIn(dir, { ...KIT, backup: undefined })}" "${target}"`);
    expect(none.status).toBe(1);
    expect(none.stderr).toMatch(/holds no backup settings/);
  });

  it('says which of the kit\'s keys a restored env does not hold as the kit has them, never their values', () => {
    const dir = scratch('recovery-kit-');
    const env = join(dir, 'backend.env');
    writeFileSync(env, 'PUBLIC_URL=https://app.nowrinkles.dev\nDATA_KEY=the-data-key\nPAYLOAD_KEY=the-payload-key\n');
    expect(helper(dir, `kit_differs "${kitIn(dir)}" "${env}"`).status).toBe(0);
    writeFileSync(env, 'DATA_KEY=another-data-key\n');
    const differs = helper(dir, `kit_differs "${kitIn(dir)}" "${env}"`);
    expect(differs.status).toBe(1);
    expect(differs.stdout.trim()).toBe('DATA_KEY PAYLOAD_KEY');
    expect(`${differs.stdout}${differs.stderr}`).not.toMatch(/the-data-key|another-data-key/);
  });

  it('reads the domain the kit was made for', () => {
    const dir = scratch('recovery-kit-');
    expect(helper(dir, `kit_domain "${kitIn(dir)}"`).stdout.trim()).toBe('nowrinkles.dev');
  });

  it('is what restore.sh takes with --kit, and restore.sh says how before anything else', () => {
    const script = readFileSync(RESTORE, 'utf8');
    expect(script).toContain('recovery-kit.sh');
    const ran = spawnScript(RESTORE, [], { encoding: 'utf8', env: process.env });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('usage: restore.sh <snapshot id | latest> [--kit <recovery kit file>]');
    const badKit = spawnScript(RESTORE, ['latest', '--kit'], { encoding: 'utf8', env: process.env });
    expect(badKit.status).toBe(1);
    expect(badKit.stderr).toContain('usage: restore.sh');
  });
});
