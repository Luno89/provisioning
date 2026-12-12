import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { batsFiles, repoBatsTools, repoRoot, runBats } from './shell-units.js';

const REPO = repoRoot();

const tools = repoBatsTools();

describe('the scripts\' unit tests, run by the pinned bats', () => {
  if ('missing' in tools) {
    it('has bats and its libraries to run them with', () => { expect.fail(tools.missing); });
    return;
  }
  const files = batsFiles(REPO);
  it('finds a tests folder of *.bats files beside the scripts', () => { expect(files.length).toBeGreaterThan(0); });
  for (const file of files) {
    describe(file, () => {
      const ran = runBats(tools, join(REPO, file), process.env);
      if (ran.results.length === 0) {
        it('runs', () => { expect.fail(`bats ran no test of ${file} (exit ${ran.code}): ${ran.stderr}`); });
        return;
      }
      for (const result of ran.results) {
        it(result.name, () => {
          expect(result.skipped, `${result.name} was skipped, which proves nothing: ${result.said}`).toBe(false);
          expect(result.ok, result.said).toBe(true);
        });
      }
    });
  }
});
