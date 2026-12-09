import { IMAGE_CACHES } from '@koala/environments/k3s/root';

export { IMAGE_CACHES };

export const imageMirrorsOnThisComputer = (): Record<string, string> =>
  Object.fromEntries(IMAGE_CACHES.map((cache) => [cache.registry, `http://127.0.0.1:${cache.port}`]));
