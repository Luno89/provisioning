import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { DEV_REGISTRY, sweepRegistry, type RegistryPlace } from './dev-registry.js';
import { freshPlaces } from './fresh-places.js';
import { pinnedImage } from './pinned-image.js';
import { dockerSaid as docker } from './processes.js';
import { until, waiting } from './until.js';

const aPlace = freshPlaces('dev-registry-');
const containers = containersOn(localCommands(process.env));
const names: string[] = [];
const images: string[] = [];

afterEach(async () => {
  for (const name of names.splice(0)) await docker('rm', '--force', '--volumes', name);
  for (const image of images.splice(0)) await docker('image', 'rm', image);
});

async function aRegistry(): Promise<{ place: RegistryPlace; at: () => Promise<string>; push: (tag: string, repository?: string) => Promise<string>; pulls: (ref: string) => Promise<boolean> }> {
  const writer = `koala-registry-test-${randomUUID().slice(0, 8)}`;
  names.push(writer);
  await containers.run(writer, [...throwawayLabel(), '-p', '127.0.0.1::5000', pinnedImage('registry')]);
  const at = async (): Promise<string> => `127.0.0.1:${await containers.published(writer, 5000)}`;
  const answering = async (): Promise<string> => {
    const address = await at();
    await until('the registry answering', async () => ((await fetch(`http://${address}/v2/`).then((answer) => answer.ok, () => false)) ? true : waiting('it does not answer yet')), async () => ((await containers.status(writer))?.state === 'running' ? undefined : 'its container stopped'));
    return address;
  };
  await answering();
  return {
    place: { writer, repository: DEV_REGISTRY.repository }, at: answering,
    async push(tag, repository = DEV_REGISTRY.repository) {
      const dir = aPlace();
      writeFileSync(join(dir, 'f'), randomBytes(300_000));
      writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY f /f\n');
      const image = `${await answering()}/${repository}:${tag}`;
      await docker('build', '-q', '-t', image, dir);
      if (!images.includes(image)) images.push(image);
      await docker('push', '-q', image);
      return (await fetch(`http://${await answering()}/v2/${repository}/manifests/${tag}`, { headers: { accept: 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json' } })).headers.get('docker-content-digest') ?? '';
    },
    async pulls(ref) {
      const base = `http://${await answering()}/v2/${ref.replace(/[:@].*$/, '')}`;
      const get = async (reference: string): Promise<{ manifests?: { digest: string }[]; layers?: { digest: string }[] } | undefined> => {
        const answer = await fetch(`${base}/manifests/${reference}`, { headers: { accept: 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json' } });
        return answer.ok ? await answer.json() as never : undefined;
      };
      const whole = async (reference: string): Promise<boolean> => {
        const found = await get(reference);
        if (found === undefined) return false;
        const parts = await Promise.all([...(found.manifests ?? []).map((one) => whole(one.digest)), ...(found.layers ?? []).map(async (one) => (await fetch(`${base}/blobs/${one.digest}`)).ok)]);
        return parts.every(Boolean);
      };
      return whole(ref.includes('@') ? ref.slice(ref.indexOf('@') + 1) : ref.slice(ref.lastIndexOf(':') + 1));
    },
  };
}

describe('the sweep of the dev stack\'s registry', () => {
  it('gives back the room of every image a newer push replaced, and the registry still serves the newest whole, the one a pod names, another project\'s, and takes the next push', async () => {
    const registry = await aRegistry();
    const app = DEV_REGISTRY.repository;
    const replaced = await registry.push('dev');
    const ran = await registry.push('dev');
    await registry.push('111111111111');
    await registry.push('dev');
    await registry.push('1', 'a-project/web');
    const uses = { tags: {}, runs: [ran] };

    const asked = await sweepRegistry(registry.place, uses, true);
    expect(asked?.tags).toEqual(['111111111111']);
    expect(asked?.size).toBeGreaterThan(600_000);
    expect(await registry.pulls(`${app}@${replaced}`)).toBe(true);

    const swept = await sweepRegistry(registry.place, uses, false);

    expect(swept!.before - swept!.after).toBeGreaterThan(500_000);
    expect(await registry.pulls(`${app}@${replaced}`)).toBe(false);
    expect(await registry.pulls(`${app}:111111111111`)).toBe(false);
    expect(await registry.pulls(`${app}:dev`)).toBe(true);
    expect(await registry.pulls(`${app}@${ran}`)).toBe(true);
    expect(await registry.pulls('a-project/web:1')).toBe(true);
    await registry.push('222222222222');
    expect(await registry.pulls(`${app}:222222222222`)).toBe(true);
    expect((await sweepRegistry(registry.place, { tags: { [`${app}:222222222222`]: 'a head' }, runs: [ran] }, false))?.manifests).toEqual([]);
  });

  it('finds none where no such registry runs, and an empty one holds nothing to remove', async () => {
    expect(await sweepRegistry({ writer: `koala-registry-test-${randomUUID().slice(0, 8)}`, repository: DEV_REGISTRY.repository }, { tags: {}, runs: [] }, false)).toBeUndefined();
    expect((await sweepRegistry((await aRegistry()).place, { tags: {}, runs: [] }, false))?.manifests).toEqual([]);
  });
});
