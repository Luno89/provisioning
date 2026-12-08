import { localCommands, type CommandRunner, type Progress } from '@koala/provision';

export const IMAGE_CACHES = [
  { registry: 'docker.io', upstream: 'https://registry-1.docker.io', port: 5101 },
  { registry: 'ghcr.io', upstream: 'https://ghcr.io', port: 5102 },
  { registry: 'quay.io', upstream: 'https://quay.io', port: 5103 },
  { registry: 'registry.k8s.io', upstream: 'https://registry.k8s.io', port: 5104 },
  { registry: 'gcr.io', upstream: 'https://gcr.io', port: 5105 },
  { registry: 'nvcr.io', upstream: 'https://nvcr.io', port: 5106 },
  { registry: 'docker.gitea.com', upstream: 'https://docker.gitea.com', port: 5107 },
  { registry: 'mirror.gcr.io', upstream: 'https://mirror.gcr.io', port: 5108 },
] as const;

const REGISTRY_IMAGE = 'registry:2';

const quiet: Progress = { line: () => undefined };

export const imageCacheContainer = (registry: string): string => `koala-image-cache-${registry.replace(/\./g, '-')}`;

const docker = (commands: CommandRunner, args: readonly string[], accept?: number[]) => commands.run({ command: 'docker', args, ...(accept ? { accept } : {}) }, quiet);

export async function ensureImageCaches(commands: CommandRunner = localCommands(process.env), progress: Progress = quiet): Promise<void> {
  for (const cache of IMAGE_CACHES) {
    const name = imageCacheContainer(cache.registry);
    const found = await docker(commands, ['inspect', '-f', '{{.State.Status}}', name], [0, 1]);
    if (found.code === 0 && found.stdout.trim() === 'running') continue;
    if (found.code === 0) await docker(commands, ['start', name]);
    else await docker(commands, ['run', '-d', '--name', name, '--restart', 'unless-stopped', '-p', `127.0.0.1:${cache.port}:5000`, '-v', `${name}:/var/lib/registry`, '-e', `REGISTRY_PROXY_REMOTEURL=${cache.upstream}`, REGISTRY_IMAGE]);
    progress.line(`the image cache for ${cache.registry} runs, kept from run to run`);
  }
}

export async function imageCacheMirrors(commands: CommandRunner): Promise<string> {
  const lines = ['mirrors:'];
  for (const cache of IMAGE_CACHES) {
    const name = imageCacheContainer(cache.registry);
    const address = (await docker(commands, ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', name])).stdout.trim();
    if (!address) throw new Error(`the image cache for ${cache.registry} has no address on Docker's network`);
    lines.push(`  "${cache.registry}":`, '    endpoint:', `      - "http://${address}:5000"`);
  }
  return `${lines.join('\n')}\n`;
}
