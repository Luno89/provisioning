import { readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = resolve(import.meta.dirname, '..', '..');
const COPY = /^COPY\s+(?:--\S+\s+)*(scripts\/\S+\.sh)\s+(\S+)$/gm;
const SOURCED = /^\.\s+"\$\(dirname "(?:\$0|\$\{BASH_SOURCE\[0\]\})"\)\/([^"]+)"/gm;

function copiedScripts(dockerfile: string): Array<{ from: string; to: string }> {
  return [...dockerfile.matchAll(COPY)].map((found) => ({ from: found[1]!, to: found[2]! }));
}

function missingBeside(dockerfile: string, read: (path: string) => string): string[] {
  const copied = copiedScripts(dockerfile);
  return copied.flatMap(({ from, to }) => [...read(from).matchAll(SOURCED)].flatMap((sourced) => {
    const needed = { from: posix.normalize(posix.join(posix.dirname(from), sourced[1]!)), to: posix.normalize(posix.join(posix.dirname(to), sourced[1]!)) };
    return copied.some((each) => each.from === needed.from && each.to === needed.to) ? [] : [`${from} loads ${needed.from}, which the image does not have at ${needed.to}`];
  }));
}

describe('the scripts the app image runs while it builds', () => {
  it('names a script copied in without what it loads beside it', () => {
    const files: Record<string, string> = { 'scripts/a.sh': '#!/bin/sh\n. "$(dirname "$0")/lib/fetched.sh"\nfetched x y\n', 'scripts/lib/fetched.sh': '' };
    expect(missingBeside('COPY scripts/a.sh /build/a.sh\nRUN sh /build/a.sh\n', (path) => files[path]!)).toEqual(['scripts/a.sh loads scripts/lib/fetched.sh, which the image does not have at /build/lib/fetched.sh']);
    expect(missingBeside('COPY scripts/a.sh /build/a.sh\nCOPY scripts/lib/fetched.sh /build/lib/fetched.sh\n', (path) => files[path]!)).toEqual([]);
  });

  it('brings, for every script the Dockerfile copies, what that script loads', () => {
    const dockerfile = readFileSync(join(REPO, 'Dockerfile'), 'utf8');
    expect(copiedScripts(dockerfile).length).toBeGreaterThan(0);
    expect(missingBeside(dockerfile, (path) => readFileSync(join(REPO, path), 'utf8'))).toEqual([]);
  });
});
