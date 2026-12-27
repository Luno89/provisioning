import { describe, expect, it } from 'vitest';
import type { Share } from '../platform/index.js';
import { shareMatches, sharesFilter, type SharesOf } from './store.js';

const share = (id: string, instanceId: string, personId: string, kind: 'app' | 'project', on: string): Share => ({ id, instanceId, personId, to: { kind, id: on } }) as Share;

const shares = [
  share('s1', 'k1', 'cy', 'app', 'books'),
  share('s2', 'k1', 'dee', 'app', 'books'),
  share('s3', 'k1', 'cy', 'project', 'books'),
  share('s4', 'k1', 'cy', 'app', 'films'),
  share('s5', 'k2', 'cy', 'app', 'books'),
];

const at = (value: unknown, path: string): unknown => path.split('.').reduce<unknown>((within, step) => (within as Record<string, unknown>)[step], value);

const asked = (of: SharesOf): string[] => shares.filter((held) => Object.entries(sharesFilter(of)).every(([path, wanted]) => at(held, path) === wanted)).map((held) => held.id);

describe('which shares the database is asked for', () => {
  it('are everything shared with a person, whichever Koala shares it', () => {
    expect(asked({ personId: 'cy' })).toEqual(['s1', 's3', 's4', 's5']);
  });

  it('are everything a Koala shares, or who one app or project of it is shared with, never the project of the same id', () => {
    expect(asked({ instanceId: 'k1' })).toEqual(['s1', 's2', 's3', 's4']);
    expect(asked({ instanceId: 'k1', to: { kind: 'app', id: 'books' } })).toEqual(['s1', 's2']);
    expect(asked({ instanceId: 'k1', to: { kind: 'project', id: 'books' } })).toEqual(['s3']);
  });

  it('are the same ones the memory store picks', () => {
    for (const of of [{ personId: 'cy' }, { instanceId: 'k1' }, { instanceId: 'k1', to: { kind: 'app' as const, id: 'books' } }]) {
      expect(asked(of)).toEqual(shares.filter(shareMatches(of)).map((held) => held.id));
    }
  });
});
