import { randomBytes } from 'node:crypto';
import { ApplicationFailure } from '@temporalio/common';
import { ignore } from '@koala/engine-core/failures';
import {
  appServiceType, claimChangeRefusal, constructClaimsOf, deployedSpecOf, placedOnPool, renderApp, specSecrets, specVolumesOf,
  type KnownAppSecrets, type LiveClaim, type Reach, type RenderedApp,
} from '../infrastructure/index.js';
import { createDatabase } from '../platform/index.js';
import type { ClusterSteps } from './cluster-steps.js';

export interface SpecAppArgs extends KnownAppSecrets {
  name: string;
  appType: string;
  clusterName: string;
  deploymentRecordId?: string | undefined;
  storage?: Record<string, string> | undefined;
}

export interface SpecAppPlace {
  deploymentId: string;
  namespace: string;
  reach: Reach;
}

interface SpecAppAsk {
  name: string;
  appType: string;
  deploymentId: string;
  deploymentRecordId?: string | undefined;
  namespace: string;
  machine: string;
  reach: Reach;
  storage: Record<string, string>;
  known: KnownAppSecrets;
}

export const specAppOf = (steps: ClusterSteps, args: SpecAppArgs, place: SpecAppPlace): Promise<RenderedApp | undefined> => specAppRendered(steps, {
  name: args.name, appType: args.appType, deploymentRecordId: args.deploymentRecordId, machine: args.clusterName, storage: args.storage ?? {},
  known: { crawl4aiApiToken: args.crawl4aiApiToken, searxngSecretKey: args.searxngSecretKey }, ...place,
});

const decoded = (data: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Buffer.from(value, 'base64').toString('utf8')]));

async function keptSecrets(kubectl: (argv: string[]) => Promise<string>, namespace: string, name: string): Promise<Record<string, string>> {
  const found = (await kubectl(['get', 'secret', name, '-n', namespace, '--ignore-not-found', '-o', 'json'])).trim();
  return found ? decoded((JSON.parse(found) as { data?: Record<string, string> }).data ?? {}) : {};
}

async function liveClaim(kubectl: (argv: string[]) => Promise<string>, namespace: string, claim: string, size: string): Promise<LiveClaim | undefined> {
  const found = (await kubectl(['get', 'pvc', claim, '-n', namespace, '--ignore-not-found', '-o', 'json'])).trim();
  if (!found) return undefined;
  const pvc = JSON.parse(found) as { spec?: { storageClassName?: string; resources?: { requests?: { storage?: string } } } };
  const held = pvc.spec?.resources?.requests?.storage ?? '';
  const storageClass = pvc.spec?.storageClassName ?? '';
  if (held === size || !storageClass) return { size: held, storageClass, classGrows: false };
  const cls = JSON.parse(await kubectl(['get', 'storageclass', storageClass, '-o', 'json'])) as { allowVolumeExpansion?: boolean };
  return { size: held, storageClass, classGrows: cls.allowVolumeExpansion === true };
}

async function specAppRendered(steps: ClusterSteps, ask: SpecAppAsk): Promise<RenderedApp | undefined> {
  const db = createDatabase(steps.database);
  await db.init();
  const specs = await db.infrastructure.getAppSpecs();
  const record = ask.deploymentRecordId ? (await db.infrastructure.getDeployments()).find((d) => d.id === ask.deploymentRecordId) : undefined;
  await db.close().catch(ignore('the specs were already read, and a connection that does not close cleanly holds nothing this step needs'));
  if (!record) throw ApplicationFailure.nonRetryable(`${ask.name} has no record Koala can read whose app it is, so it cannot tell which spec to apply`, 'AppRecordGone');
  const kubectl = (argv: string[]) => steps.access.kubectl(ask.reach, argv);
  const spec = deployedSpecOf(specs, record);
  if (!spec) {
    for (const made of constructClaimsOf(ask.appType, ask.storage)) await claimChecked(kubectl, ask, made.key, made.claim, made.size);
    return undefined;
  }

  const rendered = renderApp(spec, {
    id: ask.deploymentId,
    namespace: ask.namespace,
    serviceType: appServiceType(placedOnPool(Boolean(steps.access.here.poolName), ask.reach)),
    secrets: specSecrets(ask.appType, spec, ask.known, await keptSecrets(kubectl, ask.namespace, `${spec.id}-secret`), (kind) => (kind === 'username' ? 'koala' : randomBytes(24).toString('hex'))),
    storage: ask.storage,
  });
  const volumes = specVolumesOf(spec, ask.storage);
  for (const [i, pvc] of rendered.pvcs.entries()) {
    const volume = volumes[i];
    if (!volume?.size) throw ApplicationFailure.nonRetryable(`the spec of ${ask.appType} gives the volume ${pvc.metadata.name} no size`, 'SpecVolumeUnsized');
    await claimChecked(kubectl, ask, volume.key, pvc.metadata.name, volume.size);
  }
  return rendered;
}

async function claimChecked(kubectl: (argv: string[]) => Promise<string>, ask: SpecAppAsk, volume: string, claim: string, size: string): Promise<void> {
  const refused = claimChangeRefusal({
    what: ask.name, machine: ask.machine, volume, claim, size,
    live: await liveClaim(kubectl, ask.namespace, claim, size),
  });
  if (refused) throw ApplicationFailure.nonRetryable(refused, 'VolumeCannotChange');
}
