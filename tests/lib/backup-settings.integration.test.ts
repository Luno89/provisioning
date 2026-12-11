import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnScript } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const HELPER = new URL('../../scripts/root-node/backup-settings.sh', import.meta.url).pathname;
const scratch = scratchFolders();

function helper(dir: string, body: string, env: Record<string, string> = {}) {
  const wrapper = join(dir, 'run.sh');
  executable(wrapper, `#!/usr/bin/env bash\nset -euo pipefail\n. "${HELPER}"\nBACKUP_ENV="${join(dir, 'backup.env')}"\n${body}\n`);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['BACKUP_REPOSITORY', 'BACKUP_PASSWORD', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'].includes(name)));
  return spawnScript(wrapper, [], { encoding: 'utf8', env: { ...clean, ...env } });
}

describe('where root\'s backup settings are kept', () => {
  it('reads each from root\'s own backup env, unless the operator names it as they run the script', () => {
    const dir = scratch('backup-settings-');
    writeFileSync(join(dir, 'backup.env'), 'BACKUP_REPOSITORY=s3:https://kept.example/bucket\nBACKUP_PASSWORD=from-the-file\n', { mode: 0o600 });
    const ran = helper(dir, 'echo "$(backup_setting BACKUP_REPOSITORY) $(backup_setting BACKUP_PASSWORD) [$(backup_setting AWS_ACCESS_KEY_ID)]"', { BACKUP_PASSWORD: 'named-as-run' });
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout.trim()).toBe('s3:https://kept.example/bucket named-as-run []');
  });

  it('says backups are off when no repository is named anywhere', () => {
    const dir = scratch('backup-settings-');
    const ran = helper(dir, 'if backups_on; then echo on; else echo off; fi');
    expect(ran.stdout.trim()).toBe('off');
  });

  it('refuses a backend env that holds them, naming which and never their values, since every backup holds that env', () => {
    const dir = scratch('backup-settings-');
    const backend = join(dir, 'backend.env');
    writeFileSync(backend, 'PUBLIC_URL=https://app.example\nBACKUP_PASSWORD=never-printed\nAWS_SECRET_ACCESS_KEY=never-printed-either\n', { mode: 0o600 });
    const ran = helper(dir, `backup_settings_apart "${backend}"`);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain(`${backend} holds BACKUP_PASSWORD, AWS_SECRET_ACCESS_KEY`);
    expect(ran.stderr).toContain(join(dir, 'backup.env'));
    expect(`${ran.stdout}${ran.stderr}`).not.toContain('never-printed');
    writeFileSync(backend, 'PUBLIC_URL=https://app.example\n');
    expect(helper(dir, `backup_settings_apart "${backend}"`).status).toBe(0);
  });

  it('takes them out of a backend env a restore brought back from an older backup, leaving the rest as it was', () => {
    const dir = scratch('backup-settings-');
    const backend = join(dir, 'backend.env');
    writeFileSync(backend, 'PUBLIC_URL=https://app.example\nBACKUP_REPOSITORY=s3:https://old.example/bucket\nBACKUP_PASSWORD=old\nAWS_ACCESS_KEY_ID=old\nAWS_SECRET_ACCESS_KEY=old\nMONGO_URI=mongodb://kept\n', { mode: 0o600 });
    const ran = helper(dir, `strip_backup_settings "${backend}"`);
    expect(ran.status, ran.stderr).toBe(0);
    expect(readFileSync(backend, 'utf8')).toBe('PUBLIC_URL=https://app.example\nMONGO_URI=mongodb://kept\n');
  });
});
