import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

export default (project: TestProject): (() => void) => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'leaves-layer-')), 'mongo-component');
  project.provide('mongoPlace' as never, { dbPath } as never);
  return () => { rmSync(join(dbPath, '..'), { recursive: true, force: true }); };
};
