import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { scratch } from './scratch.js';

describe('a test file\'s scratch folders', () => {
  const { folder } = scratch('koala-scratch-', {});
  let ofTheFile = '';
  const ofACase: string[] = [];
  beforeAll(async () => { ofTheFile = await folder(); });

  it('keep the one made while the file\'s cases were set up, through the first case', async () => {
    expect(existsSync(ofTheFile)).toBe(true);
    ofACase.push(await folder());
    expect(existsSync(ofACase[0]!)).toBe(true);
  });

  it('keep it through every later case too, while the one a case made went with that case', () => {
    expect(existsSync(ofTheFile)).toBe(true);
    expect(existsSync(ofACase[0]!)).toBe(false);
  });
});
