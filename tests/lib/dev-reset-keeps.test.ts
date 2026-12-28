import { describe, expect, it } from 'vitest';
import { IMAGE_CACHES, imageCacheContainer } from '@koala/environments/k3s';
import { devResetSays, type ThisComputer } from './dev-reset-keeps.js';

const everyCache = IMAGE_CACHES.map((cache) => imageCacheContainer(cache.registry));

const computer = (volumes: string[], models: string[]): ThisComputer => ({
  volumes: async () => volumes,
  folders: async (dir) => (dir === '/var/lib/rancher' ? models : []),
});

describe('what npm run dev:reset says before it wipes', () => {
  it('names what it keeps so nothing already downloaded is downloaded again: the image caches k3s pulls through and the downloaded models', async () => {
    expect(await devResetSays(false, computer([...everyCache, 'provisioning_registry-data'], ['k3s', 'vllm-model-cache', 'radiance-model-cache']))).toEqual([
      'Kept on this computer, so the next npm run dev downloads none of it again:',
      `  every image its k3s pulled, in the caches k3s pulls through (Docker volumes koala-image-cache-*, one for each of ${IMAGE_CACHES.length} registries); the emptied cluster copies them from there`,
      '  the models downloaded to /var/lib/rancher/radiance-model-cache and /var/lib/rancher/vllm-model-cache',
    ]);
  });

  it('says which registries have no cache yet, and that no model was downloaded, rather than claiming to keep what is not there', async () => {
    const missing = new Set(['koala-image-cache-ghcr-io', 'koala-image-cache-mcr-microsoft-com']);
    expect(await devResetSays(false, computer(everyCache.filter((volume) => !missing.has(volume)), ['k3s']))).toEqual([
      'Kept on this computer, so the next npm run dev downloads none of it again:',
      `  every image its k3s pulled, in the caches k3s pulls through (Docker volumes koala-image-cache-*, one for each of ${IMAGE_CACHES.length - 2} registries); the emptied cluster copies them from there`,
      'Not kept, because this computer has nothing of it yet:',
      '  images from ghcr.io and mcr.microsoft.com have no cache here, so each is downloaded once and kept from then on',
      '  no model has been downloaded on this computer',
    ]);
  });

  it('says every image is downloaded once when this computer has no cache at all', async () => {
    expect(await devResetSays(false, computer([], ['vllm-model-cache']))).toEqual([
      'Kept on this computer, so the next npm run dev downloads none of it again:',
      '  the models downloaded to /var/lib/rancher/vllm-model-cache',
      'Not kept, because this computer has nothing of it yet:',
      '  no image is cached on this computer, so each is downloaded once by the next npm run dev and kept from then on',
    ]);
  });

  it('says what removing k3s too makes the next npm run dev download again, after what is still kept', async () => {
    const said = await devResetSays(true, computer(everyCache, ['vllm-model-cache']));
    expect(said.slice(0, 3)).toEqual(await devResetSays(false, computer(everyCache, ['vllm-model-cache'])));
    expect(said.slice(3)).toEqual([
      'Removed with k3s, and downloaded again by the next npm run dev:',
      '  k3s and its installer, and NVIDIA\'s container toolkit on a computer with an NVIDIA GPU',
    ]);
  });
});
