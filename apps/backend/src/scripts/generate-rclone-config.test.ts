import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encryptValue } from '../platform/lib/crypto.js';
import { KEY_NAMES } from '../platform/lib/keys.js';
import type { UserMetadata } from '../platform/lib/types.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { testKeyEnv } from '../platform/testing/keys.js';
import { obscureThrough, warnTo, writeRcloneConfig } from './generate-rclone-config.js';

const keys = testKeyEnv('rclone-config');
const env = { ...keys, GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'client-secret' };

async function withDrive(drive: { refreshToken: string; backupPassword?: string } | undefined) {
  const db = memoryDatabase();
  await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', roles: [], createdAt: 't', twoFactorEnabled: false, emailVerified: true, ...(drive ? { credentials: { googledrive: drive } } : {}) } as UserMetadata);
  const folder = await mkdtemp(join(tmpdir(), 'koala-rclone-'));
  return { db, out: join(folder, '.rclone-runtime.conf') };
}

const obscured = (password: string): string => `obscured(${password.length})`;

describe('the rclone config the Drive backup runs with', () => {
  it('reaches Drive with the stored refresh token, and keeps the encrypted remote under the backup password, in a file only its owner reads', async () => {
    const at = await withDrive({ refreshToken: encryptValue('refresh-1', keys[KEY_NAMES.data]!), backupPassword: encryptValue('backup-pass', keys[KEY_NAMES.data]!) });
    const warned: string[] = [];
    expect(await writeRcloneConfig({ env, db: at.db, obscure: obscured, out: at.out, warn: (line) => warned.push(line) })).toBe(at.out);
    const written = await readFile(at.out, 'utf8');
    expect(written).toContain('[gdrive]\ntype = drive\nclient_id = client-id.apps.googleusercontent.com\nclient_secret = client-secret\nscope = drive.file\n');
    expect(written).toContain('"refresh_token":"refresh-1"');
    expect(written).toContain('[gdrive-crypt]\ntype = crypt\nremote = gdrive:ProvisioningBackups/secrets-encrypted\npassword = obscured(11)\n');
    expect((await stat(at.out)).mode & 0o777).toBe(0o600);
    expect(warned).toEqual([]);
  });

  it('leaves out the encrypted remote, saying why, when the backup password cannot be opened', async () => {
    const at = await withDrive({ refreshToken: encryptValue('refresh-1', keys[KEY_NAMES.data]!), backupPassword: encryptValue('backup-pass', 'another-key') });
    const warned: string[] = [];
    await writeRcloneConfig({ env, db: at.db, obscure: obscured, out: at.out, warn: (line) => warned.push(line) });
    expect(await readFile(at.out, 'utf8')).not.toContain('[gdrive-crypt]');
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/^the backup encryption password could not be used, so the encrypted remote is left out: /);
  });

  it('writes nothing without a Google client, a connected Drive, or a refresh token it can open, saying which', async () => {
    const none = await withDrive(undefined);
    await expect(writeRcloneConfig({ env: keys, db: none.db, obscure: obscured, out: none.out, warn: () => undefined })).rejects.toThrow('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET');
    await expect(writeRcloneConfig({ env, db: none.db, obscure: obscured, out: none.out, warn: () => undefined })).rejects.toThrow('no account has connected Google Drive');
    const sealedElsewhere = await withDrive({ refreshToken: encryptValue('refresh-1', 'another-key') });
    await expect(writeRcloneConfig({ env, db: sealedElsewhere.db, obscure: obscured, out: sealedElsewhere.out, warn: () => undefined })).rejects.toThrow(/^the Google Drive refresh token could not be decrypted: /);
    await expect(readFile(none.out, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(sealedElsewhere.out, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('how the rclone config script reaches rclone and the person', () => {
  it('obscures the backup password with the rclone it names, trimming what rclone prints', () => {
    const ran: Array<{ file: string; args: readonly string[] }> = [];
    const obscure = obscureThrough('/repo/bin/rclone', (file, args) => { ran.push({ file, args }); return Buffer.from('c2VjcmV0\n'); });
    expect(obscure('backup-pass')).toBe('c2VjcmV0');
    expect(ran).toEqual([{ file: '/repo/bin/rclone', args: ['obscure', 'backup-pass'] }]);
  });

  it('says each warning on its own line', () => {
    const written: string[] = [];
    warnTo({ write: (text: string) => { written.push(text); return true; } })('the encrypted remote is left out');
    expect(written).toEqual(['the encrypted remote is left out\n']);
  });
});
