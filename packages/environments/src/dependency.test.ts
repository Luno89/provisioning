import { describe, expect, it } from 'vitest';
import { recordOf } from './dependency.js';

describe('the record a dependency\'s step is kept by', () => {
  it('names the dependency, the module that describes it and its place, so a later run can remove it', () => {
    const dependency = { id: 'thing', module: '@koala/environments/thing', title: 'a thing', placeOf: (raw: Readonly<Record<string, string>>) => ({ at: raw.at ?? '' }), step: () => { throw new Error('never made'); } };
    expect(recordOf(dependency, { at: '/somewhere' })).toEqual({ description: 'thing', module: '@koala/environments/thing', place: { at: '/somewhere' } });
  });
});
