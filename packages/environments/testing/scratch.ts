import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { removeSteps, type Step } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';

export interface Scratch<Ctx> {
  started: Step<Ctx>[];
  folder(): Promise<string>;
}

export function scratch<Ctx>(prefix: string, ctx: Ctx, root: string = tmpdir()): Scratch<Ctx> {
  const started: Step<Ctx>[] = [];
  const folders: string[] = [];
  afterEach(async () => {
    await removeSteps(started.splice(0), ctx, memoryReporter());
    for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true });
  });
  return {
    started,
    async folder() {
      const made = await mkdtemp(join(root, prefix));
      folders.push(made);
      return made;
    },
  };
}
