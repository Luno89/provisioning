import { ensureImageCaches as ensureCaches, IMAGE_CACHES } from '@koala/environments/k3s';

export { ensureImageCaches, IMAGE_CACHES, imageCacheContainer } from '@koala/environments/k3s';

export function hostFromVm(network = '10.0.2.0/24'): string {
  const [base] = network.split('/');
  const parts = (base ?? '').split('.');
  if (parts.length !== 4) throw new Error(`not an IPv4 network: ${network}`);
  return [...parts.slice(0, 3), '2'].join('.');
}

export function registriesYamlForVm(host: string): string {
  return ['mirrors:', ...IMAGE_CACHES.flatMap((cache) => [
    `  "${cache.registry}":`,
    '    endpoint:',
    `      - "http://${host}:${cache.port}"`,
  ])].join('\n');
}

export function dockerDaemonForVm(host: string): { 'registry-mirrors': string[]; 'insecure-registries': string[] } {
  return {
    'registry-mirrors': IMAGE_CACHES.filter((cache) => cache.registry === 'docker.io').map((cache) => `http://${host}:${cache.port}`),
    'insecure-registries': IMAGE_CACHES.map((cache) => `${host}:${cache.port}`),
  };
}

export function cachedImageForVm(image: string, host: string): string {
  const [registry = '', ...path] = image.split('/');
  const cache = IMAGE_CACHES.find((each) => each.registry === registry);
  if (!cache) throw new Error(`no image cache on this computer holds ${registry}, which ${image} comes from`);
  return [`${host}:${cache.port}`, ...path].join('/');
}

if (process.argv[1] && process.argv[1].endsWith('image-cache.ts') && process.argv[2] === 'ensure') {
  void ensureCaches().catch((err: unknown) => { console.error(err); process.exitCode = 1; });
}
