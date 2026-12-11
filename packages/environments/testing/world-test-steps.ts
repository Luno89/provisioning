import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { untilFound, waiting } from '@koala/provision';
import { alive, registerDescription, runOf, type StepRecord } from '../src/index.js';

registerDescription('test-file', (place) => ({
  id: `test-file-${place.name ?? ''}`,
  title: `the test file ${place.path ?? ''}`,
  check: async () => (existsSync(place.path ?? '') ? { done: true } : { done: false, why: `${place.path ?? ''} is not made` }),
  async apply() { await writeFile(place.path ?? '', 'made by a world step'); },
  async remove(_ctx, progress) {
    if (place.refuse && existsSync(place.refuse)) throw new Error(`${place.refuse} says not yet`);
    await rm(place.path ?? '', { force: true });
    progress.line(`removed ${place.path ?? ''}`);
  },
}));

registerDescription('test-failing-file', (place) => ({
  id: `test-failing-file-${place.name ?? ''}`,
  title: `the failing test file ${place.path ?? ''}`,
  check: async () => (existsSync(place.path ?? '') ? { done: true } : { done: false, why: `${place.path ?? ''} is not made` }),
  async apply() {
    await writeFile(place.path ?? '', 'half made by a world step');
    throw new Error(`${place.path ?? ''} could not be finished`);
  },
  async remove(_ctx, progress) {
    await rm(place.path ?? '', { force: true });
    progress.line(`removed ${place.path ?? ''}`);
  },
}));

registerDescription('test-gated-file', (place) => ({
  id: `test-gated-file-${place.name ?? ''}`,
  title: `the gated test file ${place.path ?? ''}`,
  check: async () => (existsSync(place.gate ?? '') && existsSync(place.path ?? '') ? { done: true } : { done: false, why: `${place.path ?? ''} is not made through ${place.gate ?? ''}` }),
  async apply() {
    const parent = await runOf(process.ppid, '', '');
    await writeFile(place.path ?? '', 'half made by a world step');
    await untilFound(`${place.gate ?? ''} to be written`, async () => (existsSync(place.gate ?? '') ? true : waiting(`${place.gate ?? ''} is not written`)), async () => (process.ppid !== parent.pid || !(await alive(parent.pid, parent.started)) ? `the test that writes the gate, process ${parent.pid}, is gone` : undefined));
  },
  async remove(_ctx, progress) {
    await rm(place.path ?? '', { force: true });
    progress.line(`removed ${place.path ?? ''}`);
  },
}));

export const TEST_STEPS_MODULE = '@koala/environments/testing';

export const fileRecord = (folder: string, name: string, refuse?: string): StepRecord => ({ description: 'test-file', module: TEST_STEPS_MODULE, place: { name, path: join(folder, name), ...(refuse ? { refuse } : {}) } });
export const gatedRecord = (folder: string, name: string): StepRecord => ({ description: 'test-gated-file', module: TEST_STEPS_MODULE, place: { name, path: join(folder, name), gate: join(folder, `${name}.gate`) } });
export const failingRecord = (folder: string, name: string): StepRecord => ({ description: 'test-failing-file', module: TEST_STEPS_MODULE, place: { name, path: join(folder, name) } });
