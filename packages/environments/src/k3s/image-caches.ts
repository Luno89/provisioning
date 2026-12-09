import { localCommands, type CommandRunner, type Progress } from '@koala/provision';
import { IMAGE_CACHES } from './image-cache-list.js';

export { IMAGE_CACHES };


const REGISTRY_IMAGE = 'registry:2.8.3@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373';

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
