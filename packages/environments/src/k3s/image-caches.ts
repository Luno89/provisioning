import { failureOf } from '@koala/engine-core/failures';
import { takesConnection } from '@koala/engine-core/http';
import { localCommands, type CommandRunner, type Progress } from '@koala/provision';
import { IMAGE_CACHES } from './image-cache-list.js';

export { IMAGE_CACHES };


const REGISTRY_IMAGE = 'registry:2.8.3@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373';
const MODE_LABEL = 'koala.image-cache.mode';
const OFFLINE_MODE = 'offline';
const PROXY_MODE = 'proxy';
const READONLY_ENV = 'REGISTRY_STORAGE_MAINTENANCE_READONLY={"enabled":true}';

const quiet: Progress = { line: () => undefined };

export type UpstreamReach = (upstream: string) => Promise<string | undefined>;

export async function upstreamReachable(upstream: string, connect: (host: string, port: number) => Promise<void> = takesConnection): Promise<string | undefined> {
  const parsed = new URL(upstream);
  const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
  try {
    await connect(parsed.hostname, port);
    return undefined;
  } catch (err) {
    return failureOf(err).reason;
  }
}

export const imageCacheContainer = (registry: string): string => `koala-image-cache-${registry.replace(/\./g, '-')}`;

const docker = (commands: CommandRunner, args: readonly string[], accept?: number[]) => commands.run({ command: 'docker', args, ...(accept ? { accept } : {}) }, quiet);

const runArgsFor = (cache: (typeof IMAGE_CACHES)[number], name: string, offline: boolean): string[] => [
  'run', '-d', '--name', name, '--restart', 'unless-stopped',
  '-p', `127.0.0.1:${cache.port}:5000`,
  '-v', `${name}:/var/lib/registry`,
  '--label', `${MODE_LABEL}=${offline ? OFFLINE_MODE : PROXY_MODE}`,
  ...(offline ? ['-e', READONLY_ENV] : ['-e', `REGISTRY_PROXY_REMOTEURL=${cache.upstream}`]),
  REGISTRY_IMAGE,
];

export async function ensureImageCaches(commands: CommandRunner = localCommands(process.env), progress: Progress = quiet, reach: UpstreamReach = upstreamReachable): Promise<void> {
  for (const cache of IMAGE_CACHES) {
    const name = imageCacheContainer(cache.registry);
    const found = await docker(commands, ['inspect', '-f', `{{.State.Status}} {{index .Config.Labels "${MODE_LABEL}"}}`, name], [0, 1]);
    const [status = '', mode = ''] = found.code === 0 ? found.stdout.trim().split(/\s+/) : [];
    if (status === 'running' && mode !== OFFLINE_MODE) continue;
    const unreachable = await reach(cache.upstream);
    if (unreachable !== undefined) {
      if (status === 'running' && mode === OFFLINE_MODE) continue;
      if (found.code === 0) await docker(commands, ['rm', '-f', name]);
      await docker(commands, runArgsFor(cache, name, true));
      progress.line(`cannot reach ${cache.upstream} (${unreachable}); serving the image cache for ${cache.registry} offline from what it already holds`);
      continue;
    }
    if (found.code === 0 && mode !== OFFLINE_MODE) {
      await docker(commands, ['start', name]);
    } else {
      if (found.code === 0) await docker(commands, ['rm', '-f', name]);
      await docker(commands, runArgsFor(cache, name, false));
    }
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
