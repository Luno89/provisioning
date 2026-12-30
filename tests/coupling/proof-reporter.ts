import { join, relative, resolve } from 'node:path';
import type { Reporter, TestModule } from 'vitest/node';
import { thisProcess } from '@koala/environments/run';
import { wasCut } from '../tiers/whole-files.js';
import { writeRunEnded } from './proof-store.js';
import { collecting, hashesOf, RUN_TAG, runTag } from './staged.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

export default class ProofReporter implements Reporter {
  onInit(): void {
    process.env[RUN_TAG] = runTag(thisProcess());
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    const staged = collecting(process.env);
    const tag = process.env[RUN_TAG];
    if (!staged || !tag) return;
    const tests = modules.map((module) => relative(ROOT, module.moduleId));
    writeRunEnded(join(staged, tag), { at: new Date().toISOString(), results: Object.fromEntries(modules.map((module, index) => [tests[index]!, wasCut(module) ? 'skipped' : module.state()])), hashes: hashesOf(ROOT, tests) });
  }
}
