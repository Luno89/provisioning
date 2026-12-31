import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DISK_TESTS } from '@koala/environments';
import { bytes, localCommands } from '@koala/provision';
import { containersOn } from '@koala/provision/testing/containers';
import { KOALA, usedTags } from './built-images.js';
import { locked } from './file-lock.js';
import { here } from './processes.js';

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const COMMIT_TAG = /^[0-9a-f]{12}$/;
const STORE = '/var/lib/registry';
const KUBECONFIG = '/etc/rancher/k3s/k3s.yaml';
const KUBECTL = join(resolve(import.meta.dirname, '..', '..'), 'bin/kubectl');

export interface RegistryPlace { writer: string; repository: string }
export const DEV_REGISTRY: RegistryPlace = { writer: 'nowrinkles-registry-writer', repository: KOALA.repo };
export const DEV_TAG = 'dev';

interface Manifest { manifests?: { digest: string }[]; config?: { digest: string; size: number }; layers?: { digest: string; size: number }[] }
export interface RegistryHeld { tags: Record<string, string>; manifests: Map<string, Manifest> }
export interface RegistryUses { tags: Record<string, string>; runs: readonly string[] }
export interface KeptRef { ref: string; why: string }
export interface StaleInRegistry { tags: string[]; manifests: string[]; images: number; size: number; kept: KeptRef[] }
export interface SweptRegistry extends StaleInRegistry { before: number; after: number }

const LISTED = `set -e
cd "$1/docker/registry/v2/repositories/$2/_manifests" 2>/dev/null || exit 0
for link in tags/*/current/link; do
  [ -f "$link" ] || continue
  tag="\${link#tags/}"
  printf 'tag %s %s\\n' "\${tag%%/*}" "$(cat "$link")"
done
for link in revisions/sha256/*/link; do
  [ -f "$link" ] || continue
  digest="$(cat "$link")"
  hex="\${digest#sha256:}"
  printf 'manifest %s %s\\n' "$digest" "$(base64 < "$1/docker/registry/v2/blobs/sha256/$(printf %.2s "$hex")/$hex/data" | tr -d '\\n')"
done`;

const REMOVED = `set -e
cd "$1/docker/registry/v2/repositories/$2/_manifests"
shift 2
for one in "$@"; do
  case "$one" in
    sha256:*) rm -rf "revisions/sha256/\${one#sha256:}" tags/*/index/sha256/"\${one#sha256:}" ;;
    *) rm -rf "tags/$one" ;;
  esac
done
registry garbage-collect /etc/docker/registry/config.yml >/dev/null`;

export function registryHeldIn(said: string): RegistryHeld {
  const held: RegistryHeld = { tags: {}, manifests: new Map() };
  for (const line of said.split('\n').filter(Boolean)) {
    const [kind, name = '', value = ''] = line.split(' ');
    if (kind === 'tag') held.tags[name] = value;
    else held.manifests.set(name, JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as Manifest);
  }
  return held;
}

export const imagesRunBy = (cluster: string): string[] =>
  [...new Set([...cluster.matchAll(/\/nowrinkles\/app(?::[\w.-]+)?@(sha256:[0-9a-f]{64})/g)].map((found) => found[1]!))];

export function staleInRegistry(held: RegistryHeld, uses: RegistryUses, repository: string = KOALA.repo): StaleInRegistry {
  const kept: KeptRef[] = [];
  const tags: string[] = [];
  const reached = new Set<string>();
  const reach = (digest: string, from: string): void => {
    if (reached.has(digest)) return;
    const manifest = held.manifests.get(digest);
    if (manifest === undefined) throw new Error(`${from} leads to ${digest}, which the registry does not hold`);
    reached.add(digest);
    for (const one of manifest.manifests ?? []) if (held.manifests.has(one.digest)) reach(one.digest, digest);
  };
  for (const [tag, digest] of Object.entries(held.tags)) {
    const why = tag === DEV_TAG ? 'the dev stack\'s Koala starts from it'
      : COMMIT_TAG.test(tag) ? uses.tags[`${repository}:${tag}`] : 'no build of a commit gives that name';
    if (why === undefined) {
      tags.push(tag);
      continue;
    }
    kept.push({ ref: tag, why });
    reach(digest, tag);
  }
  for (const digest of uses.runs) {
    if (!held.manifests.has(digest) || reached.has(digest)) continue;
    kept.push({ ref: digest, why: 'this computer\'s cluster runs it' });
    reach(digest, digest);
  }
  const parts = (digests: Iterable<string>): Map<string, number> =>
    new Map([...digests].flatMap((digest) => { const { config, layers = [] } = held.manifests.get(digest)!; return [...(config ? [config] : []), ...layers]; }).map((part) => [part.digest, part.size]));
  const manifests = [...held.manifests.keys()].filter((digest) => !reached.has(digest));
  const stays = parts(reached);
  const size = [...parts(manifests)].reduce((sum, [digest, one]) => (stays.has(digest) ? sum : sum + one), 0);
  const inside = new Set(manifests.flatMap((digest) => (held.manifests.get(digest)!.manifests ?? []).map((one) => one.digest)));
  return { tags, manifests, images: manifests.filter((digest) => !inside.has(digest)).length, size, kept };
}

const IN = 'the dev stack\'s registry';

export function registryReport(swept: SweptRegistry | undefined, dryRun: boolean): string[] {
  if (swept === undefined) return ['no dev stack\'s registry is on this computer'];
  const count = swept.images;
  const images = `${count} image${count === 1 ? '' : 's'} from ${IN} that nothing pulls${swept.tags.length === 0 ? '' : `, ${swept.tags.join(', ')} among them`}`;
  const kept = swept.kept.map((one) => `kept ${one.ref} in ${IN}: ${one.why}`);
  if (count + swept.tags.length === 0) return [`every image in ${IN} is in use (${bytes(swept.before)})`, ...kept];
  if (dryRun) return [`would remove ${images}: ${bytes(swept.size)} of the ${bytes(swept.before)} it takes`, ...kept];
  return [`removed ${images}: it took ${bytes(swept.before)} and now takes ${bytes(swept.after)}`, ...kept];
}

const containers = containersOn(localCommands(process.env));

async function taken(writer: string): Promise<number> {
  return Number((await containers.exec(writer, ['du', '-sk', STORE])).split('\t')[0]) * 1024;
}

export async function sweepRegistry(place: RegistryPlace, uses: RegistryUses, dryRun: boolean): Promise<SweptRegistry | undefined> {
  const status = await containers.status(place.writer);
  if (status === undefined) return undefined;
  if (status.state !== 'running') throw new Error(`${place.writer} is ${status.state}, so what it holds cannot be read`);
  const stale = staleInRegistry(registryHeldIn(await containers.exec(place.writer, ['sh', '-c', LISTED, 'sh', STORE, place.repository])), uses, place.repository);
  const before = await taken(place.writer);
  const gone = [...stale.tags, ...stale.manifests];
  if (dryRun || gone.length === 0) return { ...stale, before, after: before };
  if (stale.manifests.some((digest) => !DIGEST.test(digest))) throw new Error(`the registry names an image by what is no digest: ${stale.manifests.join(', ')}`);
  const run = await here.run({ command: 'docker', args: ['container', 'inspect', '-f', '{{.Config.Image}}', place.writer] });
  if (run.code !== 0) throw new Error(`the image ${place.writer} runs cannot be read: ${run.stderr.trim()}`);
  await containers.stop(place.writer);
  try {
    await containers.runToEnd(['--volumes-from', place.writer, '--entrypoint', 'sh', run.stdout.trim(), '-c', REMOVED, 'sh', STORE, place.repository, ...gone]);
  } finally {
    await containers.start(place.writer);
  }
  return { ...stale, before, after: await taken(place.writer) };
}

async function runByThisComputer(): Promise<string[]> {
  if (!existsSync(KUBECONFIG)) return [];
  const run = await here.run({ command: KUBECTL, args: ['--kubeconfig', KUBECONFIG, 'get', 'pods,deployments,statefulsets,daemonsets,jobs,cronjobs', '-A', '-o', 'json'] });
  if (run.code !== 0) throw new Error(`what this computer's cluster runs cannot be read, so nothing it may pull is removed: ${run.stderr.trim()}`);
  return imagesRunBy(run.stdout);
}

export function registryHeldStill<T>(work: () => Promise<T>): Promise<T> {
  mkdirSync(DISK_TESTS, { recursive: true });
  return locked(join(DISK_TESTS, 'dev-registry.lock'), 'the dev stack\'s registry', work);
}

export async function sweepDevRegistry(repo: string, dryRun: boolean, place: RegistryPlace = DEV_REGISTRY): Promise<string[]> {
  if (await containers.status(place.writer) === undefined) return registryReport(undefined, dryRun);
  return registryHeldStill(async () => registryReport(await sweepRegistry(place, { tags: await usedTags(repo), runs: await runByThisComputer() }, dryRun), dryRun));
}
