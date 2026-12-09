import { chmod, mkdir } from 'node:fs/promises';
import type { TestProject } from 'vitest/node';
import { layerPlace } from '@koala/environments/testing';

export const READ_ONLY_MONGO = 'KOALA_RUN_ENDS_READ_ONLY_MONGO';

export default async function setup(project: TestProject): Promise<void> {
  if (process.env[READ_ONLY_MONGO] !== 'yes') return;
  const dbPath = layerPlace('mongo', project.name);
  await mkdir(dbPath);
  await chmod(dbPath, 0o500);
}
