import { chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const READ_ONLY_MONGO = 'KOALA_RUN_ENDS_READ_ONLY_MONGO';

export default async function setup(): Promise<void> {
  if (process.env[READ_ONLY_MONGO] !== 'yes') return;
  const dbPath = join(tmpdir(), 'mongo');
  await mkdir(dbPath);
  await chmod(dbPath, 0o500);
}
