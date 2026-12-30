import { describe, expect, it } from 'vitest';
import { imagesRunBy, registryHeldIn, registryReport, staleInRegistry } from './dev-registry.js';

const digest = (letter: string): string => `sha256:${letter.repeat(64)}`;
const manifest = (config: string, ...layers: [string, number][]): string =>
  Buffer.from(JSON.stringify({ config: { digest: digest(config), size: 1 }, layers: layers.map(([layer, size]) => ({ digest: digest(layer), size })) })).toString('base64');
const index = (...of: string[]): string => Buffer.from(JSON.stringify({ manifests: of.map((one) => ({ digest: digest(one) })) })).toString('base64');

const SAID = [
  `tag dev ${digest('1')}`,
  `tag 111111111111 ${digest('3')}`,
  `tag 222222222222 ${digest('4')}`,
  `tag v2026.12.18 ${digest('5')}`,
  `manifest ${digest('1')} ${index('2')}`,
  `manifest ${digest('2')} ${manifest('a', ['b', 100], ['c', 10])}`,
  `manifest ${digest('3')} ${manifest('d', ['b', 100], ['e', 20])}`,
  `manifest ${digest('4')} ${manifest('f', ['b', 100])}`,
  `manifest ${digest('5')} ${manifest('a', ['b', 100])}`,
  `manifest ${digest('6')} ${index('7')}`,
  `manifest ${digest('7')} ${manifest('8', ['9', 500], ['b', 100])}`,
  '',
].join('\n');

describe('what the dev stack\'s registry holds that nothing can pull any more', () => {
  const held = registryHeldIn(SAID);

  it('is every image no kept name leads to, with the parts only it has, and a name of a commit nothing uses', () => {
    const chosen = staleInRegistry(held, { tags: { 'nowrinkles/app:222222222222': 'it is the image of the head of /code/main' }, runs: [] });
    expect(chosen.tags).toEqual(['111111111111']);
    expect(chosen.manifests.sort()).toEqual([digest('3'), digest('6'), digest('7')]);
    expect(chosen.images).toBe(2);
    expect(chosen.size).toBe(500 + 1 + 20 + 1);
    expect(chosen.kept).toEqual([
      { ref: 'dev', why: 'the dev stack\'s Koala starts from it' },
      { ref: '222222222222', why: 'it is the image of the head of /code/main' },
      { ref: 'v2026.12.18', why: 'no build of a commit gives that name' },
    ]);
  });

  it('is never what a pod on this computer\'s cluster names by its digest, nor what that is made of', () => {
    const chosen = staleInRegistry(held, { tags: {}, runs: [digest('6')] });
    expect(chosen.manifests.sort()).toEqual([digest('3'), digest('4')]);
    expect(chosen.kept).toContainEqual({ ref: digest('6'), why: 'this computer\'s cluster runs it' });
  });

  it('refuses a tag that leads to an image the registry does not hold', () => {
    expect(() => staleInRegistry(registryHeldIn(`tag dev ${digest('1')}\n`), { tags: {}, runs: [] })).toThrow(`dev leads to ${digest('1')}, which the registry does not hold`);
  });

  it('reads the digests a cluster names of Koala\'s own image, and no other image\'s', () => {
    expect(imagesRunBy(`{"image":"127.0.0.1:5001/nowrinkles/app:dev"},{"imageID":"127.0.0.1:5001/nowrinkles/app@${digest('6')}"},{"image":"127.0.0.1:5001/nowrinkles/app:dev@${digest('1')}"},{"image":"mongo:8@${digest('9')}"},{"image":"x/nowrinkles/app@${digest('6')}"}`)).toEqual([digest('6'), digest('1')]);
  });
});

describe('what the registry sweep says', () => {
  const GB = 1024 ** 3;
  const kept = [{ ref: 'dev', why: 'the dev stack\'s Koala starts from it' }];

  it('names how many images and names went and how much room the registry gave back', () => {
    expect(registryReport({ tags: ['111111111111'], manifests: [digest('3'), digest('6'), digest('7')], images: 2, size: 2 * GB, kept, before: 8 * GB, after: GB }, false)).toEqual([
      'removed 2 images from the dev stack\'s registry that nothing pulls, 111111111111 among them: it took 8.0 GB and now takes 1.0 GB',
      'kept dev in the dev stack\'s registry: the dev stack\'s Koala starts from it',
    ]);
  });

  it('says what would go when only asked, that nothing is unused, and that there is no registry', () => {
    expect(registryReport({ tags: [], manifests: [digest('3')], images: 1, size: 2 * GB, kept: [], before: 8 * GB, after: 8 * GB }, true)).toEqual(['would remove 1 image from the dev stack\'s registry that nothing pulls: 2.0 GB of the 8.0 GB it takes']);
    expect(registryReport({ tags: [], manifests: [], images: 0, size: 0, kept: [], before: GB, after: GB }, false)).toEqual(['every image in the dev stack\'s registry is in use (1.0 GB)']);
    expect(registryReport(undefined, false)).toEqual(['no dev stack\'s registry is on this computer']);
  });
});
