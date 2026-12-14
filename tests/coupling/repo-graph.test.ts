import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { keepNewest } from './repo-graph.js';

const aPlace = freshPlaces('repo-graph-');

describe('keeping the newest graphs in the shared folder', () => {
  it('keeps the newest and removes the rest, a graph another build removed after the folder was listed included', () => {
    const folder = aPlace();
    for (const [name, at] of [['a.json', 1], ['b.json', 2], ['c.json', 3]] as const) {
      writeFileSync(join(folder, name), '{}');
      utimesSync(join(folder, name), at, at);
    }
    keepNewest(folder, /\.json$/, 1, (listed) => [...readdirSync(listed), 'gone.json']);
    expect(readdirSync(folder)).toEqual(['c.json']);
    expect(existsSync(join(folder, 'gone.json'))).toBe(false);
  });
});
