import { randomBytes } from 'node:crypto';
import { ApplicationFailure } from '@temporalio/common';
import { ignore } from '@koala/engine-core/failures';
import {
  appServiceType, claimChangeRefusal, claimsByNamespace, deployedSpecOf, disksLeftOut, nextcloudBeforeRoot, placedOnPool, renderApp, sizesToApply, specSecrets, volumesMade,
  type HeldClaim, type HeldClaims, type KnownAppSecrets, type Reach, type RenderedApp,
} from '../infrastructure/index.js';
import { createDatabase } from '../platform/index.js';
import type { ClusterSteps } from './cluster-steps.js';

export interface AppToApplyArgs extends KnownAppSecrets {
  name: string;
  appType: string;
  strategy: string;
  clusterName: string;
  deploymentRecordId?: string | undefined;
  storage?: Record<string, string> | undefined;
  growing?: Record<string, string> | undefined;
}

export interface AppPlace {
  deploymentId: string;
  namespace: string;
  reach: Reach;
}

export interface AppToApply {
  renderedSpec?: RenderedApp;
  storage: Record<string, string>;
}

type Kubectl = (argv: string[]) => Promise<string>;

const decoded = (data: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Buffer.from(value, 'base64').toString('utf8')]));

async function keptSecrets(kubectl: Kubectl, namespace: string, name: string): Promise<Record<string, string>> {
  const found = (await kubectl(['get', 'secret', name, '-n', namespace, '--ignore-not-found', '-o', 'json'])).trim();
  return found ? decoded((JSON.parse(found) as { data?: Record<string, string> }).data ?? {}) : {};
}

async function classGrows(kubectl: Kubectl, storageClass: string): Promise<boolean> {
  if (!storageClass) return false;
  const cls = JSON.parse(await kubectl(['get', 'storageclass', storageClass, '-o', 'json'])) as { allowVolumeExpansion?: boolean };
  return cls.allowVolumeExpansion === true;
}

async function specDeployedBy(steps: ClusterSteps, args: AppToApplyArgs) {
  const db = createDatabase(steps.database);
  await db.init();
  const specs = await db.infrastructure.getAppSpecs();
  const record = args.deploymentRecordId ? (await db.infrastructure.getDeployments()).find((d) => d.id === args.deploymentRecordId) : undefined;
  await db.close().catch(ignore('the specs were already read, and a connection that does not close cleanly holds nothing this step needs'));
  if (!record) throw ApplicationFailure.nonRetryable(`${args.name} has no record Koala can read whose app it is, so it cannot tell which spec to apply`, 'AppRecordGone');
  return deployedSpecOf(specs, record);
}

async function growthChecked(kubectl: Kubectl, args: AppToApplyArgs, volume: { key: string; claim: string; fixedByChart?: boolean | undefined }, size: string, held: HeldClaim): Promise<void> {
  const live = { ...held, classGrows: held.size !== size && await classGrows(kubectl, held.storageClass) };
  const refused = claimChangeRefusal({ what: args.name, machine: args.clusterName, volume: volume.key, claim: volume.claim, size, fixedByChart: volume.fixedByChart, live });
  if (refused) throw ApplicationFailure.nonRetryable(refused, 'VolumeCannotChange');
}

export async function appToApply(steps: ClusterSteps, args: AppToApplyArgs, place: AppPlace): Promise<AppToApply> {
  const kubectl: Kubectl = (argv) => steps.access.kubectl(place.reach, argv);
  const beforeRoot = await nextcloudBeforeRoot(kubectl, { name: args.name, namespace: place.namespace, appType: args.appType });
  if (beforeRoot) throw ApplicationFailure.nonRetryable(beforeRoot, 'NextcloudBeforeRoot');
  const spec = await specDeployedBy(steps, args);
  const made = volumesMade(args, spec);
  const held: HeldClaims = spec || made.some((volume) => volume.claim)
    ? claimsByNamespace(await kubectl(['get', 'pvc', '-n', place.namespace, '-o', 'json'])).get(place.namespace) ?? new Map<string, HeldClaim>()
    : new Map<string, HeldClaim>();

  const lost = spec ? disksLeftOut(spec, held) : [];
  if (lost.length) {
    throw ApplicationFailure.nonRetryable(
      `${args.name} keeps ${lost.join(', ')} on ${args.clusterName}, which its spec no longer makes, and applying it would delete what is on them, so nothing was changed: copy what you need off them, then remove ${args.name} and deploy it anew`,
      'DiskWouldBeLost',
    );
  }

  const storage = sizesToApply(made, held, args.storage ?? {}, args.growing);
  for (const { key, claim, fixedByChart } of made) {
    const size = storage[key];
    if (spec && claim && !size) throw ApplicationFailure.nonRetryable(`the spec of ${args.appType} gives the volume ${claim} no size`, 'SpecVolumeUnsized');
    const live = claim ? held.get(claim) : undefined;
    if (claim && size && live && args.growing?.[key]) await growthChecked(kubectl, args, { key, claim, fixedByChart }, size, live);
  }
  if (!spec) return { storage };

  const known = { crawl4aiApiToken: args.crawl4aiApiToken, searxngSecretKey: args.searxngSecretKey };
  const renderedSpec = renderApp(spec, {
    id: place.deploymentId,
    namespace: place.namespace,
    serviceType: appServiceType(placedOnPool(Boolean(steps.access.here.poolName), place.reach)),
    secrets: specSecrets(args.appType, spec, known, await keptSecrets(kubectl, place.namespace, `${spec.id}-secret`), (kind) => (kind === 'username' ? 'koala' : randomBytes(24).toString('hex'))),
    storage,
  });
  return { renderedSpec, storage };
}
