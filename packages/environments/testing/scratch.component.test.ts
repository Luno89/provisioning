import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { scratch } from './scratch.js';

const { folder } = scratch('koala-scratch-', {});

describe('a test file\'s scratch folders', () => {
  let ofTheFile = '';
  const ofACase: string[] = [];
  beforeAll(async () => { ofTheFile = await folder('file'); });

  it('keep the one the file asked for, through the first case', async () => {
    expect(existsSync(ofTheFile)).toBe(true);
    ofACase.push(await folder());
    expect(existsSync(ofACase[0]!)).toBe(true);
  });

  it('keep it through every later case too, while the one a case made went with that case', () => {
    expect(existsSync(ofTheFile)).toBe(true);
    expect(existsSync(ofACase[0]!)).toBe(false);
  });
});

describe('a later group\'s scratch folders, asked for once cases of the file have run', () => {
  let ofTheFile = '';
  beforeAll(async () => { ofTheFile = await folder('file'); });

  it('keep the one the file asked for through the group\'s first case', () => {
    expect(existsSync(ofTheFile)).toBe(true);
  });

  it('and through its later cases', () => {
    expect(existsSync(ofTheFile)).toBe(true);
  });
});
