import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach } from 'vitest';
import { removeSteps, type Step } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';

export type Lives = 'file' | 'case';

export interface Scratch<Ctx> {
  started: Step<Ctx>[];
  folder(lives?: Lives): Promise<string>;
}

const removed = async (folders: string[]): Promise<void> => {
  for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true });
};

export function scratch<Ctx>(prefix: string, ctx: Ctx, root: string = tmpdir()): Scratch<Ctx> {
  const started: Step<Ctx>[] = [];
  const ofTheCase: string[] = [];
  const ofTheFile: string[] = [];
  afterEach(async () => {
    await removeSteps(started.splice(0), ctx, memoryReporter());
    await removed(ofTheCase);
  });
  afterAll(() => removed(ofTheFile));
  return {
    started,
    async folder(lives = 'case') {
      const made = await mkdtemp(join(root, prefix));
      (lives === 'file' ? ofTheFile : ofTheCase).push(made);
      return made;
    },
  };
}
