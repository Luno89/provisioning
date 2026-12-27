import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MARKER, markerProblems } from './rules.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SOURCES = ['apps', 'packages', 'tests'];
const SKIPPED = /(^|\/)(node_modules|dist|build|\.generated|fixture[\w-]*)(\/|$)/;

const sources = (): string[] =>
  execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...SOURCES], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0').filter((path) => /\.tsx?$/.test(path) && !SKIPPED.test(path));

const read = (path: string): string | undefined => (existsSync(`${ROOT}${path}`) ? readFileSync(`${ROOT}${path}`, 'utf8') : undefined);

describe('the copies marked as made knowingly in this repository', () => {
  it('each name a file that is there and mentions what is copied', () => {
    const marked = sources().filter((file) => file !== 'tests/copies/rules.ts' && file !== 'tests/copies/rules.test.ts' && read(file)?.includes(MARKER));
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.flatMap((file) => markerProblems(read(file)!, file, read))).toEqual([]);
  });
});
