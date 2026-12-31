import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { KeptProof } from './proofs.js';
import { eachProof, keepProofs, proofsIn, stagedIn } from './proof-store.js';
import { versionsOf } from './versions.js';
import { RUN_ENDED, runTag } from './staged.js';
import { writeRan } from './ran-record.js';

const dir = mkdtempSync(join(tmpdir(), 'koala-proof-store-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let made = 0;
const aPlace = (): string => { made += 1; const place = join(dir, String(made)); mkdirSync(place); return place; };

const proof = (test: string, at: string, files: Record<string, string>): KeptProof => ({ test, at, passed: true, layer: 'unit', testHash: 't', files, versions: {}, links: [], units: [] });
const HERE = '/checkouts/main';
const LOCK = JSON.stringify({ packages: { '': { name: 'koala' }, 'node_modules/mongodb': { version: '6.12.0' }, 'node_modules/mongodb/node_modules/bson': { version: '6.0.0' } } });

describe('the proofs kept across checkouts', () => {
  it('reads back what was kept, one record per test file and content it ran against, the newer run of the same content in its place', () => {
    const store = aPlace();
    const first = proof('a.test.ts', '2026-12-11T09:00:00.000Z', { 'a.ts': '1' });
    const again = { ...first, at: '2026-12-11T10:00:00.000Z', passed: false };
    const other = proof('a.test.ts', '2026-12-11T11:00:00.000Z', { 'a.ts': '2' });

    keepProofs(store, [first], HERE);
    keepProofs(store, [again, other], HERE);

    expect(proofsIn(store).sort((a, b) => a.at.localeCompare(b.at))).toEqual([again, other]);
  });

  it('is read one proof at a time, and a proof another run drops as it is read is left out', () => {
    const store = aPlace();
    keepProofs(store, ['a', 'b', 'c'].map((name) => proof(`${name}.test.ts`, '2026-12-11T09:00:00.000Z', { 'a.ts': '1' })), HERE);

    const reading = eachProof(store);
    const first = reading.next().value as KeptProof;
    keepProofs(store, [proof('b.test.ts', '2026-12-11T10:00:00.000Z', { 'a.ts': '2' })], HERE, 1);

    expect([first.test, ...[...reading].map((one) => one.test)]).toEqual(['a.test.ts', 'c.test.ts']);
  });

  it('keeps only the newest records of each test file', () => {
    const store = aPlace();
    const runs = Array.from({ length: 5 }, (_, index) => proof('a.test.ts', `2026-12-11T0${index}:00:00.000Z`, { 'a.ts': String(index) }));

    keepProofs(store, runs, HERE, 2);
    keepProofs(store, [proof('b.test.ts', '2026-12-11T00:00:00.000Z', { 'b.ts': '1' })], HERE, 2);

    expect(proofsIn(store).map((one) => `${one.test} ${one.files['a.ts'] ?? one.files['b.ts']}`).sort()).toEqual(['a.test.ts 3', 'a.test.ts 4', 'b.test.ts 1']);
  });

  it('keeps the newest records of each test file for each checkout that kept them, so no checkout\'s runs push out what another judges by', () => {
    const store = aPlace();
    const mains = proof('a.test.ts', '2026-12-11T00:00:00.000Z', { 'a.ts': 'main' });
    const branch = Array.from({ length: 4 }, (_, index) => proof('a.test.ts', `2026-12-12T0${index}:00:00.000Z`, { 'a.ts': `branch-${index}` }));

    keepProofs(store, [mains], '/checkouts/main', 2);
    keepProofs(store, branch, '/checkouts/redesign', 2);

    expect(proofsIn(store).map((one) => one.files['a.ts']).sort()).toEqual(['branch-2', 'branch-3', 'main']);

    keepProofs(store, [proof('a.test.ts', '2026-12-13T00:00:00.000Z', { 'a.ts': 'main-2' }), proof('a.test.ts', '2026-12-13T01:00:00.000Z', { 'a.ts': 'main-3' })], '/checkouts/main', 2);

    expect(proofsIn(store).map((one) => one.files['a.ts']).sort()).toEqual(['branch-2', 'branch-3', 'main-2', 'main-3']);
  });

  it('holds one record when two checkouts ran a test file on the same content, the newer run in its place for both', () => {
    const store = aPlace();
    const first = proof('a.test.ts', '2026-12-11T09:00:00.000Z', { 'a.ts': '1' });
    const again = { ...first, at: '2026-12-11T10:00:00.000Z' };

    keepProofs(store, [first], '/checkouts/main', 2);
    keepProofs(store, [again], '/checkouts/redesign', 2);
    keepProofs(store, Array.from({ length: 3 }, (_, index) => proof('a.test.ts', `2026-12-12T0${index}:00:00.000Z`, { 'a.ts': `branch-${index}` })), '/checkouts/redesign', 2);

    expect(proofsIn(store).map((one) => `${one.files['a.ts']} ${one.at}`).sort()).toEqual(['1 2026-12-11T10:00:00.000Z', 'branch-1 2026-12-12T01:00:00.000Z', 'branch-2 2026-12-12T02:00:00.000Z']);
  });

});

describe('the runs waiting to be judged', () => {
  const staged = (): string => {
    const place = aPlace();
    mkdirSync(join(place, 'locks'));
    writeFileSync(join(place, 'locks', 'l1.json'), JSON.stringify(versionsOf(LOCK, JSON.stringify({ components: [] }))));
    return place;
  };

  it('takes each ended run\'s test files, passed or failed by what the run said of them, with the versions they ran', () => {
    const place = staged();
    mkdirSync(join(place, 'r1'));
    writeRan(join(place, 'r1', 'a.json'), { testFile: 'a.test.ts', files: { 'a.ts': [] }, hashes: { 'a.ts': '1' }, lock: 'l1' });
    writeRan(join(place, 'r1', 'a.child-0.json'), { testFile: 'a.test.ts', files: { 'c.ts': [] }, hashes: { 'c.ts': '3' }, lock: 'l1' });
    writeRan(join(place, 'r1', 'b.json'), { testFile: 'b.test.ts', files: { 'b.ts': [] }, hashes: { 'b.ts': '2' }, lock: 'l1' });
    writeRan(join(place, 'r1', 's.json'), { testFile: 's.test.ts', files: { 's.ts': [] }, hashes: { 's.ts': '4' }, lock: 'l1' });
    writeFileSync(join(place, 'r1', RUN_ENDED), JSON.stringify({ at: '2026-12-11T10:00:00.000Z', results: { 'a.test.ts': 'passed', 'b.test.ts': 'failed', 'c.test.ts': 'failed', 's.test.ts': 'skipped' } }));

    const found = stagedIn(place);

    expect(found.going).toEqual([]);
    expect(found.ended).toEqual([join(place, 'r1')]);
    expect(found.runs.map(({ test, passed, parts, versions }) => ({ test, passed, parts: parts.map((part) => Object.keys(part.files)[0]).sort(), versions }))).toEqual([
      { test: 'a.test.ts', passed: true, parts: ['a.ts', 'c.ts'], versions: { mongodb: '6.12.0' } },
      { test: 'b.test.ts', passed: false, parts: ['b.ts'], versions: { mongodb: '6.12.0' } },
      { test: 'c.test.ts', passed: false, parts: [], versions: {} },
    ]);
  });

  it('leaves a run whose process still runs for a later judging, and counts a file its ended run said nothing of as not passed', () => {
    const place = staged();
    const going = join(place, runTag({ pid: 101, started: '5' }));
    mkdirSync(going);
    writeRan(join(going, 'a.json'), { testFile: 'a.test.ts', files: {}, hashes: {}, lock: 'l1' });
    mkdirSync(join(place, 'r2'));
    writeRan(join(place, 'r2', 'a.json'), { testFile: 'a.test.ts', files: {}, hashes: {}, lock: 'l1' });
    writeFileSync(join(place, 'r2', RUN_ENDED), JSON.stringify({ at: '2026-12-11T10:00:00.000Z', results: {} }));

    const found = stagedIn(place, (owner) => owner.pid === 101 && owner.started === '5');

    expect(found.going).toEqual([going]);
    expect(found.neverEnded).toEqual([]);
    expect(found.runs).toMatchObject([{ test: 'a.test.ts', passed: false, unfinished: true }]);
  });

  it('takes as ended a run whose process said it ended and went while it was being looked at', () => {
    const place = staged();
    const ending = join(place, runTag({ pid: 303, started: '9' }));
    mkdirSync(ending);
    writeRan(join(ending, 'a.json'), { testFile: 'a.test.ts', files: {}, hashes: {}, lock: 'l1' });
    const endsAsAsked = (): boolean => {
      writeFileSync(join(ending, RUN_ENDED), JSON.stringify({ at: '2026-12-11T10:00:00.000Z', results: { 'a.test.ts': 'passed' } }));
      return false;
    };

    const found = stagedIn(place, endsAsAsked);

    expect(found.ended).toEqual([ending]);
    expect(found.neverEnded).toEqual([]);
    expect(found.runs).toMatchObject([{ test: 'a.test.ts', passed: true }]);
  });

  it('sets apart as never ended a run whose process is gone without saying it ended, and one that names no process, keeping their test files as not passed', () => {
    const place = staged();
    const killed = join(place, runTag({ pid: 202, started: '7' }));
    mkdirSync(killed);
    writeRan(join(killed, 'a.json'), { testFile: 'a.test.ts', files: { 'a.ts': [] }, hashes: { 'a.ts': '1' }, lock: 'l1' });
    const unnamed = join(place, 'd0e5e6e1-4baa-4a35-bfa1-ffe59f22ab5d');
    mkdirSync(unnamed);
    writeRan(join(unnamed, 'b.json'), { testFile: 'b.test.ts', files: {}, hashes: {}, lock: 'l1' });

    const found = stagedIn(place, (owner) => owner.pid === 202 && owner.started === '8');

    expect(found.going).toEqual([]);
    expect(found.ended).toEqual([]);
    expect(found.neverEnded).toEqual([{ folder: killed, pid: 202 }, { folder: unnamed }]);
    expect(found.runs.map(({ test, passed, unfinished, parts }) => ({ test, passed, unfinished, parts: parts.length }))).toEqual([
      { test: 'a.test.ts', passed: false, unfinished: true, parts: 1 },
      { test: 'b.test.ts', passed: false, unfinished: true, parts: 1 },
    ]);
  });

  it('takes a run another test file carried out, as the scripts\' bats runner carries out each bats file, as passed or failed by that file', () => {
    const place = staged();
    mkdirSync(join(place, 'r4'));
    writeRan(join(place, 'r4', 'decide.json'), { testFile: 'scripts/tests/decide.bats', ranBy: 'tests/lib/scripts-bats.test.ts', tags: ['unit'], files: { 'scripts/decide.sh': [] }, hashes: { 'scripts/decide.sh': '5' }, lock: 'l1' });
    writeRan(join(place, 'r4', 'ready.json'), { testFile: 'scripts/tests/ready.bats', ranBy: 'tests/lib/other-bats.test.ts', tags: ['unit'], files: {}, hashes: {}, lock: 'l1' });
    writeFileSync(join(place, 'r4', RUN_ENDED), JSON.stringify({ at: '2026-12-11T10:00:00.000Z', results: { 'tests/lib/scripts-bats.test.ts': 'passed', 'tests/lib/other-bats.test.ts': 'failed' } }));

    expect(stagedIn(place).runs.map(({ test, passed }) => ({ test, passed }))).toEqual([
      { test: 'scripts/tests/decide.bats', passed: true },
      { test: 'scripts/tests/ready.bats', passed: false },
      { test: 'tests/lib/other-bats.test.ts', passed: false },
      { test: 'tests/lib/scripts-bats.test.ts', passed: true },
    ]);
  });

  it('refuses a run whose lockfile was not kept, naming it', () => {
    const place = staged();
    mkdirSync(join(place, 'r3'));
    writeRan(join(place, 'r3', 'a.json'), { testFile: 'a.test.ts', files: {}, hashes: {}, lock: 'gone' });
    writeFileSync(join(place, 'r3', RUN_ENDED), JSON.stringify({ at: '2026-12-11T10:00:00.000Z', results: { 'a.test.ts': 'passed' } }));

    expect(() => stagedIn(place)).toThrow(`a.test.ts ran with lockfile gone, which ${join(place, 'locks', 'gone.json')} does not hold`);
  });
});
