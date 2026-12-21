import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MARKER, markerProblems } from './rules.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SOURCES = ['apps', 'packages', 'tests'];
const SKIPPED = /(^|\/)(node_modules|dist|build|\.generated|fixture[\w-]*)(\/|$)/;

const under = (folder: string): string[] =>
  readdirSync(`${ROOT}${folder}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (SKIPPED.test(path)) return [];
    return entry.isDirectory() ? under(path) : [path];
  });

const sources = (): string[] => SOURCES.flatMap(under).filter((path) => /\.tsx?$/.test(path));

const read = (path: string): string | undefined => (existsSync(`${ROOT}${path}`) ? readFileSync(`${ROOT}${path}`, 'utf8') : undefined);

describe('the copies marked as made knowingly in this repository', () => {
  it('each name a file that is there and mentions what is copied', () => {
    const marked = sources().filter((file) => file !== 'tests/copies/rules.ts' && file !== 'tests/copies/rules.test.ts' && read(file)?.includes(MARKER));
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.flatMap((file) => markerProblems(read(file)!, file, read))).toEqual([]);
  });
});
