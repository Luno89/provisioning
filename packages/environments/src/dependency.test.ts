import { describe, expect, it } from 'vitest';
import { defineDependency, recordOf } from './dependency.js';
import { stepOf } from './registry.js';

describe('a dependency once defined', () => {
  it('makes the step a run recorded it with again: its recorded place is read as its own place, then described', async () => {
    const read: Array<Readonly<Record<string, string>>> = [];
    defineDependency({
      id: 'dependency-defined',
      module: '@koala/environments/defined',
      title: 'a defined thing',
      placeOf: (raw) => { read.push(raw); if (raw.at === undefined) throw new Error('a defined thing is placed by at'); return { at: raw.at }; },
      step: (place) => ({ id: `defined-at-${place.at}`, title: 'a defined thing', check: async () => ({ done: true }), apply: async () => undefined, wipe: async () => undefined, gone: async () => ({ done: true }), ended: async () => undefined, remove: async () => undefined }),
    });
    expect((await stepOf({ description: 'dependency-defined', module: '@koala/environments/defined', place: { at: '/there', left: 'over' } })).id).toBe('defined-at-/there');
    expect(read).toEqual([{ at: '/there', left: 'over' }]);
    await expect(stepOf({ description: 'dependency-defined', module: '@koala/environments/defined', place: {} })).rejects.toThrow('a defined thing is placed by at');
  });
});

describe('the record a dependency\'s step is kept by', () => {
  it('names the dependency, the module that describes it and its place, so a later run can remove it', () => {
    const dependency = { id: 'thing', module: '@koala/environments/thing', title: 'a thing', placeOf: (raw: Readonly<Record<string, string>>) => ({ at: raw.at ?? '' }), step: () => { throw new Error('never made'); } };
    expect(recordOf(dependency, { at: '/somewhere' })).toEqual({ description: 'thing', module: '@koala/environments/thing', place: { at: '/somewhere' } });
  });
});
