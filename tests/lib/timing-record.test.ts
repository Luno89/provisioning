import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { keepTook, timingRecord, usualIn } from './timing-record.js';
import type { Timed } from './timings.js';

const aPlace = freshPlaces('timing-record-');

const row = (commit: string, kind: Timed['kind'], name: string, seconds: number): Timed => ({ at: '2026-12-28T00:00:00Z', commit, kind, name, seconds });

describe('the record a run is judged against', () => {
  it('is the file a gate names when one does', () => {
    expect(timingRecord({ KOALA_GATE_TIMINGS: '/a/gate/timings.jsonl' })).toBe('/a/gate/timings.jsonl');
  });

  it('says what each test, hook, setup, sweep and layer usually took, reading the file once and only when first asked', () => {
    const file = join(aPlace(), 'timings.jsonl');
    let asked = 0;
    const usual = usualIn(() => { asked += 1; return file; });
    expect(asked).toBe(0);
    writeFileSync(file, [row('c1', 'test', 'a > b', 2), row('c2', 'test', 'a > b', 4), row('c3', 'test', 'a > b', 9), row('c3', 'hook', 'a > beforeAll', 30), row('c3', 'layer', 'unit apps/backend', 100)].map((one) => `${JSON.stringify(one)}\n`).join(''));
    expect(usual('test', 'a > b')).toEqual({ seconds: 4, runs: 3 });
    expect(usual('hook', 'a > beforeAll')).toEqual({ seconds: 30, runs: 1 });
    expect(usual('layer', 'unit apps/backend')).toEqual({ seconds: 100, runs: 1 });
    expect(usual('test', 'new > one')).toBeUndefined();
    expect(asked).toBe(1);
  });

  it('has no usual time for anything when nothing has been recorded yet', () => {
    expect(usualIn(() => join(aPlace(), 'none.jsonl'))('test', 'a > b')).toBeUndefined();
  });
});

describe('how long a setup, a sweep or a layer took', () => {
  it('is added to the record of the commit a gate runs', () => {
    const file = join(aPlace(), 'timings.jsonl');
    keepTook({ KOALA_GATE_TIMINGS: file, KOALA_GATE_COMMIT: 'abc' }, 'setup', 'apps/backend container', 61.5);
    expect(JSON.parse(readFileSync(file, 'utf8')) as Timed).toMatchObject({ commit: 'abc', kind: 'setup', name: 'apps/backend container', seconds: 61.5 });
  });

  it('is kept nowhere outside a gate, where no commit is being judged', () => {
    const file = join(aPlace(), 'timings.jsonl');
    keepTook({ KOALA_GATE_TIMINGS: file }, 'sweep', 'what gone test runs left', 2);
    expect(usualIn(() => file)('sweep', 'what gone test runs left')).toBeUndefined();
  });
});
