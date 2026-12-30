import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { holdFile, letGo } from './held-file.js';

const folder = freshPlaces('held-file-');

describe('a file held by one at a time', () => {
  it('is refused, with the reason, to one whose word that it waits could not be said, and still goes to the next', async () => {
    const file = join(folder(), 'cache.lock');
    const first = await holdFile(file, 'the cache', () => undefined);
    await expect(holdFile(file, 'the cache', () => { throw new Error('the holder could not be read'); })).rejects.toThrow('the holder could not be read');
    await letGo(first);
    const next = await holdFile(file, 'the cache', () => undefined);
    await letGo(next);
    expect(next.exitCode).toBe(0);
  });
});
