import { describe, expect, it } from 'vitest';
import { LIMITS_PLUGIN } from '../../eslint.bug-backed.mjs';
import { messagesOf } from './linter.js';

const lint = (code: string): string[] => messagesOf(code, { limits: LIMITS_PLUGIN }, { 'limits/no-time-limit-on-a-test': 'error' }, 'src/sample.test.ts');

describe('a time limit on a test', () => {
  it.each([
    ['a test', "it('signs in', async () => { await signIn(); }, 60_000);"],
    ['a test, by a name', "it('signs in', async () => { await signIn(); }, LIMIT);"],
    ['a test, worked out', "test('signs in', async () => { await signIn(); }, 60 * 1000);"],
    ['a test, in its options', "it('signs in', { timeout: 60_000 }, async () => { await signIn(); });"],
    ['a test run for each of a table', "it.each(rows)('signs in %s', async () => { await signIn(); }, 60_000);"],
    ['a test run alone', "it.only('signs in', async () => { await signIn(); }, 60_000);"],
    ['a group of tests', "describe('signing in', { timeout: 60_000 }, () => { tests(); });"],
    ['what runs before the tests', 'beforeAll(async () => { await start(); }, 240_000);'],
    ['what runs after each test', 'afterEach(async () => { await stop(); }, LIMIT);'],
    ['every test of a file', 'vi.setConfig({ testTimeout: 60_000 });'],
  ])('is refused on %s, saying what a wait ends on instead', (_name, code) => {
    const messages = lint(code);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('ends on what it waits for');
  });

  it.each([
    ['a test with none', "it('signs in', async () => { await signIn(); });"],
    ['a test whose body has a name', "it('signs in', signsIn);"],
    ['a test with other options', "it('signs in', { retry: 0 }, async () => { await signIn(); });"],
    ['a hook with none', 'beforeAll(async () => { await start(); });'],
    ['a table of numbers', "it.each([1, 2])('adds %i', (n) => { expect(add(n)).toBe(n); });"],
    ['a pattern asked about text', 'const found = pattern.test(line, 1, 2);'],
    ['what the tested code is given as its own limit', "it('gives up', async () => { await ask({ timeout: 5 }); });"],
  ])('is not seen in %s', (_name, code) => {
    expect(lint(code)).toEqual([]);
  });
});
