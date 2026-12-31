import { describe, expect, it } from 'vitest';
import { branchFor, brokenPart, joined, kindOf, manifestFrom, overLimit, partsOf, treeLines, withoutFailureWords, type Manifest } from './carry.js';

const COMMIT = 'a'.repeat(40);
const text = (value: unknown): string => `${JSON.stringify(value)}\n`;

describe('splitting an archive into parts a git host takes', () => {
  it('cuts every part at the size asked, the last holding what is left, and together they are the whole', () => {
    expect(partsOf('records.tar.zst', 25, 10)).toEqual([
      { name: 'records.tar.zst.part00', from: 0, size: 10 },
      { name: 'records.tar.zst.part01', from: 10, size: 10 },
      { name: 'records.tar.zst.part02', from: 20, size: 5 },
    ]);
    expect(partsOf('records.tar.zst', 20, 10).map((part) => part.size)).toEqual([10, 10]);
  });

  it('cuts under the 50 MB GitHub recommends when no size is asked, and refuses only past the 100 MB it takes', () => {
    expect(partsOf('r', 120_000_000).map((part) => part.size)).toEqual([50_000_000, 50_000_000, 20_000_000]);
    expect(overLimit([{ name: 'a', size: 100_000_000 }])).toBeUndefined();
    expect(overLimit([{ name: 'a', size: 100_000_001 }])).toContain('a is ');
  });

  it('names a file past the limit and by how much, and says nothing of one at it', () => {
    expect(overLimit([{ name: 'a', size: 10 }], 10)).toBeUndefined();
    expect(overLimit([{ name: 'a', size: 10 }, { name: 'b', size: 2048 }], 1024)).toBe('b is 2.0 KB, past the 1.0 KB a file may be on GitHub');
  });
});

describe('the branch a pack makes', () => {
  it('is named for the day, and a second one that day is numbered, never written over the first', () => {
    expect(branchFor('2026-12-31', [])).toBe('carry/2026-12-31');
    expect(branchFor('2026-12-31', ['carry/2026-12-30', 'carry/2026-12-31'])).toBe('carry/2026-12-31-2');
    expect(branchFor('2026-12-31', ['carry/2026-12-31', 'carry/2026-12-31-2'])).toBe('carry/2026-12-31-3');
  });

  it('holds its files as plain blobs in one tree', () => {
    expect(treeLines([{ name: 'README.md', blob: 'b1' }, { name: 'manifest.json', blob: 'b2' }])).toBe('100644 blob b1\tREADME.md\n100644 blob b2\tmanifest.json\n');
  });
});

describe('checking what came against what was packed', () => {
  const manifest: Manifest = { commit: COMMIT, archives: [{ name: 'r', parts: [{ name: 'r.part00', size: 3, sha256: 'one' }, { name: 'r.part01', size: 2, sha256: 'two' }] }] };
  const came = (parts: Record<string, string>) => new Map(Object.entries(parts));

  it('says nothing when every part is there as it was packed', () => {
    expect(brokenPart(manifest, came({ 'r.part00': 'one', 'r.part01': 'two' }))).toBeUndefined();
  });

  it('names the part that is missing, and the part that changed', () => {
    expect(brokenPart(manifest, came({ 'r.part00': 'one' }))).toBe('r.part01 is missing');
    expect(brokenPart(manifest, came({ 'r.part00': 'other', 'r.part01': 'two' }))).toBe('r.part00 is not as it was packed: its checksum is other, and one was recorded');
  });

  it('reads back the manifest a pack wrote, and refuses one that names no parts', () => {
    expect(manifestFrom(text(manifest))).toEqual(manifest);
    expect(() => manifestFrom('{}')).toThrow('manifest.json names no archives');
  });
});

describe('what is carried', () => {
  it('is only the records known to hold no more than names, hashes, dates and times', () => {
    expect(kindOf('koala-coupling/proofs/a.test.ts.0123456789abcdef.json')).toBe('proof');
    expect(kindOf('koala-coupling/proofs/kept-by/0123456789abcdef.json')).toBe('keep list');
    expect(kindOf(`koala-gates/${COMMIT}.json`)).toBe('gate record');
    expect(kindOf(`koala-gates/passed/${'b'.repeat(32)}.jsonl`)).toBe('passes');
    expect(kindOf('koala-gates/timings.jsonl')).toBe('times');
    expect(kindOf('koala-gates/rehearsed-root.json')).toBe('rehearsed root');
    expect(kindOf('claude-notes/memory/MEMORY.md')).toBe('note');
    expect(kindOf('claude-notes/plans/s1-drafts/deep/a.md')).toBe('note');
  });

  it('is nothing else: not a file half written, a lock, what is held on this computer, or a path that climbs out', () => {
    for (const path of ['koala-coupling/proofs/a.json.4211', 'koala-gates/image-holds.lock', 'koala-gates/image-holds/one', 'koala-gates/.env', 'config', 'claude-notes/../x', 'koala-coupling/proofs/../../config.json']) expect(kindOf(path)).toBeUndefined();
  });

  it('leaves the words a failed step printed behind, keeping which step and files failed, and that a step was not run', () => {
    const record = { commit: COMMIT, checked: [{ name: 'lint' }], failed: [{ script: 'test:unit', files: ['a.test.ts'], why: ['a.test.ts: token abc'] }, { script: 'lint', why: ['not run: no room'] }] };
    expect(JSON.parse(withoutFailureWords(JSON.stringify(record)))).toEqual({
      ...record,
      failed: [{ script: 'test:unit', files: ['a.test.ts'], why: ['what it printed was left on the computer it ran on'] }, { script: 'lint', why: ['not run: the reason was left on the computer it ran on'] }],
    });
    const passed = text({ commit: COMMIT, checked: [] });
    expect(withoutFailureWords(passed)).toBe(passed);
  });
});

describe('joining a carried record with the one already here', () => {
  it('leaves what is the same alone, whatever kind it is', () => {
    expect(joined('gate record', 'same', 'same')).toEqual({ keep: true });
  });

  it('takes the later run of a proof of the same code, as the store itself does', () => {
    const early = text({ test: 'a', at: '2026-12-30T00:00:00.000Z', passed: true });
    const late = text({ test: 'a', at: '2026-12-31T00:00:00.000Z', passed: false });
    expect(joined('proof', early, late)).toEqual({ write: late });
    expect(joined('proof', late, early)).toEqual({ keep: true });
    expect(joined('rehearsed root', early, late)).toEqual({ write: late });
  });

  it('names in one keep list every proof either names, at its later run', () => {
    const list = (records: Record<string, string>) => text({ by: '/c', records: Object.fromEntries(Object.entries(records).map(([name, at]) => [name, { test: 't', at }])) });
    const both = joined('keep list', list({ a: '1', b: '5' }), list({ b: '3', c: '2' }));
    expect(both).toEqual({ write: list({ a: '1', b: '5', c: '2' }) });
    expect(joined('keep list', list({ a: '1', b: '5' }), list({ b: '3' }))).toEqual({ keep: true });
  });

  it('holds each row of times and passes once, the times in the order they were taken', () => {
    const [one, two, three] = ['1', '2', '3'].map((at) => text({ at }));
    expect(joined('times', `${one}${three}`, `${one}${two}`)).toEqual({ write: `${one}${two}${three}` });
    expect(joined('passes', `${one}${three}`, `${three}`)).toEqual({ keep: true });
  });

  it('refuses two different records of one commit, but not one that lacks only the words left behind', () => {
    const here = text({ commit: COMMIT, failed: [{ script: 'lint', why: ['said here'] }] });
    expect(joined('gate record', here, withoutFailureWords(here))).toEqual({ keep: true });
    expect(joined('gate record', here, text({ commit: COMMIT, checked: [] }))).toEqual({ refused: expect.stringContaining('different runs of this commit') });
  });

  it('refuses a note that differs, since only its writer can join two', () => {
    expect(joined('note', 'mine', 'theirs')).toEqual({ refused: expect.stringContaining('only you can join') });
  });
});
