import { readdir } from 'node:fs/promises';
import { IMAGE_CACHES, imageCacheContainer } from '@koala/environments/k3s';
import { MODEL_CACHE_ROOT } from '@koala/engine-core/downloaded-models';
import { localCommands } from '@koala/provision';

export interface ThisComputer {
  volumes(): Promise<string[]>;
  folders(dir: string): Promise<string[]>;
}

const MODEL_CACHE = /-model-cache$/;

const listed = (names: readonly string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

export async function devResetSays(all: boolean, computer: ThisComputer): Promise<string[]> {
  const volumes = new Set(await computer.volumes());
  const cached = IMAGE_CACHES.filter((cache) => volumes.has(imageCacheContainer(cache.registry)));
  const uncached = IMAGE_CACHES.filter((cache) => !volumes.has(imageCacheContainer(cache.registry)));
  const models = (await computer.folders(MODEL_CACHE_ROOT)).filter((name) => MODEL_CACHE.test(name)).sort().map((name) => `${MODEL_CACHE_ROOT}/${name}`);
  const kept = [
    ...(cached.length > 0 ? [`  every image its k3s pulled, in the caches k3s pulls through (Docker volumes ${imageCacheContainer('*')}, one for each of ${cached.length} registries); the emptied cluster copies them from there`] : []),
    ...(models.length > 0 ? [`  the models downloaded to ${listed(models)}`] : []),
  ];
  const notKept = [
    ...(cached.length === 0 ? ['  no image is cached on this computer, so each is downloaded once by the next npm run dev and kept from then on'] : []),
    ...(cached.length > 0 && uncached.length > 0 ? [`  images from ${listed(uncached.map((cache) => cache.registry))} have no cache here, so each is downloaded once and kept from then on`] : []),
    ...(models.length === 0 ? ['  no model has been downloaded on this computer'] : []),
  ];
  return [
    ...(kept.length > 0 ? ['Kept on this computer, so the next npm run dev downloads none of it again:', ...kept] : []),
    ...(notKept.length > 0 ? ['Not kept, because this computer has nothing of it yet:', ...notKept] : []),
    ...(all ? ['Removed with k3s, and downloaded again by the next npm run dev:', '  k3s and its installer, and NVIDIA\'s container toolkit on a computer with an NVIDIA GPU'] : []),
  ];
}

export const thisComputer = (): ThisComputer => ({
  volumes: async () => (await localCommands(process.env).run({ command: 'docker', args: ['volume', 'ls', '--format', '{{.Name}}'] }, { line: () => undefined })).stdout.split('\n').map((line) => line.trim()).filter(Boolean),
  folders: async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  },
});

if (process.argv[1]?.endsWith('dev-reset-keeps.ts')) {
  void devResetSays(process.argv.includes('--all'), thisComputer()).then(
    (lines) => { console.log(lines.join('\n')); },
    (err: unknown) => { console.error(err); process.exitCode = 1; },
  );
}
