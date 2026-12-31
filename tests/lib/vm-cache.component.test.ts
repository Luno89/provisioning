import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { keptVmImage } from './vm-cache.js';

const aPlace = freshPlaces('vm-images-');
const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');

describe('a VM image kept for every checkout on this computer', () => {
  it('is downloaded once when two runs want it at the same moment, and refused when it is not the one pinned', async () => {
    const folder = join(aPlace(), 'not', 'made', 'yet');
    const fetched: string[] = [];
    const image = { file: 'a.qcow2', url: 'https://images.example/a.qcow2', sha256: sha256('the image'), user: 'a' };
    const fetchAs = (content: string) => async (url: string, to: string): Promise<void> => {
      fetched.push(url);
      await new Promise((done) => setImmediate(done));
      writeFileSync(to, content);
    };
    expect(await Promise.all([keptVmImage(image, fetchAs('the image'), folder), keptVmImage(image, fetchAs('the image'), folder)])).toEqual([join(folder, 'a.qcow2'), join(folder, 'a.qcow2')]);
    expect(fetched).toEqual([image.url]);
    await expect(keptVmImage({ ...image, file: 'b.qcow2' }, fetchAs('another'), folder)).rejects.toThrow(`b.qcow2 has sha256 ${sha256('another')}, not the pinned ${image.sha256}`);
    expect(existsSync(join(folder, 'b.qcow2'))).toBe(false);
  });
});
