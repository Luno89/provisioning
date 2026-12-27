import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const LINT = (JSON.parse(readFileSync(new URL('../../apps/backend/package.json', import.meta.url), 'utf8')) as { scripts: { lint: string } }).scripts.lint;

describe('the backend\'s lint', () => {
  it('runs in two halves, so each fits the 4 GB root lints an update with, and leaves out of the second only what the first took', () => {
    const halves = /^eslint (?<first>src\/[\w-]+(?: src\/[\w-]+)*) && eslint \. --ignore-pattern 'src\/\{(?<left>[\w,-]+)\}\/\*\*'$/.exec(LINT)?.groups;
    expect(halves, LINT).toBeDefined();
    expect(halves!.first!.split(' ').map((folder) => folder.replace('src/', ''))).toEqual(halves!.left!.split(','));
  });
});
