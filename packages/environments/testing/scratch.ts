import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect } from 'vitest';
import { removeSteps, type Step } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';

export interface Scratch<Ctx> {
  started: Step<Ctx>[];
  folder(): Promise<string>;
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
    async folder() {
      const made = await mkdtemp(join(root, prefix));
      (expect.getState().currentTestName === undefined ? ofTheFile : ofTheCase).push(made);
      return made;
    },
  };
}
