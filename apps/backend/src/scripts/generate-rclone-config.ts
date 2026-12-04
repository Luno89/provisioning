import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';
import { execFileSync } from 'child_process';
import dotenv from 'dotenv';
import { childEnv } from '@koala/engine-core/child-env';
import { writePrivate } from '@koala/engine-core/files';
import { createDatabase, databaseSettingsFrom, decryptValue, loadKeys, type Database } from '../platform/index.js';
import { finishScript } from './finish-script.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../../../');

export interface RcloneConfigAsked {
  env: NodeJS.ProcessEnv;
  db: Pick<Database, 'init' | 'accounts'>;
  obscure: (password: string) => string;
  out: string;
  warn: (line: string) => void;
}

export type RunFile = (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv }) => Buffer | string;

export const obscureThrough = (rclone: string, run: RunFile = execFileSync) => (password: string): string => run(rclone, ['obscure', password], { env: childEnv() }).toString().trim();

export const warnTo = (stream: { write: (text: string) => unknown } = process.stderr) => (line: string): void => { stream.write(`${line}\n`); };

export async function writeRcloneConfig(asked: RcloneConfigAsked): Promise<string> {
  const jwtSecret = loadKeys(asked.env).data;
  const clientId = asked.env.GOOGLE_CLIENT_ID;
  const clientSecret = asked.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET name the Google client rclone reaches Drive through, and one is not set');

  await asked.db.init();
  const users = await asked.db.accounts.getUsers();
  const gd = users.map((u) => u.credentials?.googledrive).find((drive) => drive?.refreshToken);
  if (!gd?.refreshToken) throw new Error('no account has connected Google Drive');

  let refreshToken: string;
  try {
    refreshToken = decryptValue(gd.refreshToken, jwtSecret);
  } catch (err) {
    throw new Error(`the Google Drive refresh token could not be decrypted: ${(err as Error).message}`);
  }

  const token = JSON.stringify({
    access_token: '',
    token_type: 'Bearer',
    refresh_token: refreshToken,
    expiry: '2000-01-01T00:00:00Z',
  });

  const lines = [
    '[gdrive]',
    'type = drive',
    `client_id = ${clientId}`,
    `client_secret = ${clientSecret}`,
    'scope = drive.file',
    `token = ${token}`,
    '',
  ];

  if (gd.backupPassword) {
    try {
      const obscured = asked.obscure(decryptValue(gd.backupPassword, jwtSecret));
      lines.push(
        '[gdrive-crypt]',
        'type = crypt',
        'remote = gdrive:ProvisioningBackups/secrets-encrypted',
        `password = ${obscured}`,
        'filename_encryption = standard',
        '',
      );
    } catch (err) {
      asked.warn(`the backup encryption password could not be used, so the encrypted remote is left out: ${(err as Error).message}`);
    }
  }

  await writePrivate(asked.out, lines.join('\n'));
  return asked.out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  dotenv.config({ path: path.join(ROOT, 'apps/backend/.env'), quiet: true });
  const rclonePath = path.join(ROOT, 'bin/rclone');
  const rclone = existsSync(rclonePath) ? rclonePath : 'rclone';
  void finishScript(writeRcloneConfig({
    env: process.env,
    db: createDatabase(databaseSettingsFrom(process.env)),
    obscure: obscureThrough(rclone),
    out: path.join(ROOT, '.rclone-runtime.conf'),
    warn: warnTo(),
  }), 'the rclone config could not be written');
}
