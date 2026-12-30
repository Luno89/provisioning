import { createHash } from 'node:crypto';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { cachedK3s, k3sCache } from './k3s-mirror.js';

const BYTES = Buffer.from('a k3s binary');
const PIN = { version: 'v1.36.4+k3s1', sha256: createHash('sha256').update(BYTES).digest('hex') };
const fresh = freshPlaces('k3s-cache-');

describe('the k3s kept on this computer', () => {
  it('is kept in the account\'s own home, not the throwaway one each test file is given, so no file downloads it again', () => {
    expect(homedir()).not.toBe(userInfo().homedir);
    expect(k3sCache()).toBe(join(userInfo().homedir, '.cache', 'koala', 'k3s'));
  });

  it('is downloaded once when two ask for it at the same moment', async () => {
    const dir = fresh();
    const asked: string[] = [];
    const download = async (url: string): Promise<Buffer> => {
      asked.push(url);
      await new Promise((done) => setImmediate(done));
      return BYTES;
    };
    const [first, second] = await Promise.all([cachedK3s(PIN, dir, download), cachedK3s(PIN, dir, download)]);
    expect(first).toBe(second);
    expect(asked).toHaveLength(1);
  });
});
