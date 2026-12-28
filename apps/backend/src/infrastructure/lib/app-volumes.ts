import { strategyOf } from 'cdktf-infra/app-stack-plan';
import { IMMICH_VOLUMES } from 'cdktf-infra/immich-images';
import { NATIVE_VOLUMES } from 'cdktf-infra/volume-sizes';
import { listAt, textAt } from '../../platform/lib/json-shapes.js';
import { specClaimsOf, type AppSpec } from './app-spec.js';
import { parseQuantity } from './host-memory-plan.js';

export interface AppVolume {
  key: string;
  size?: string | undefined;
  growingTo?: string | undefined;
}

export interface MadeVolume {
  key: string;
  claim?: string | undefined;
  size?: string | undefined;
  fixedByChart?: boolean | undefined;
}

export interface HeldClaim {
  size: string;
  storageClass: string;
}

export type HeldClaims = ReadonlyMap<string, HeldClaim>;

type VolumesOf = Pick<AppSpec, 'id' | 'volumes'>;

const NATIVE_CLAIMS: Readonly<Record<string, Readonly<Record<string, { claim: string; size: string }>>>> = {
  ...NATIVE_VOLUMES,
  immich: IMMICH_VOLUMES,
};

const CHART_VOLUMES: Readonly<Record<string, readonly MadeVolume[]>> = {
  wordpress: [{ key: 'db', claim: 'data-wordpress-mariadb-0', fixedByChart: true }, { key: 'web', claim: 'wordpress' }],
  nextcloud: [{ key: 'db' }, { key: 'web' }],
  prometheus: [{ key: 'server', claim: 'prometheus-prometheus-kube-prometheus-prometheus-db-prometheus-prometheus-kube-prometheus-prometheus-0', fixedByChart: true }],
};

export function volumesMade(dep: { appType?: string | undefined; strategy: string }, spec: VolumesOf | undefined): MadeVolume[] {
  if (spec) return specClaimsOf(spec);
  const appType = dep.appType ?? '';
  if (strategyOf(appType, dep.strategy) !== 'native') return [...(CHART_VOLUMES[appType] ?? [])];
  return Object.entries(NATIVE_CLAIMS[appType] ?? {}).map(([key, made]) => ({ key, ...made }));
}

export function claimsByNamespace(listJson: string): Map<string, Map<string, HeldClaim>> {
  const byNamespace = new Map<string, Map<string, HeldClaim>>();
  for (const item of listAt(JSON.parse(listJson) as unknown, 'items')) {
    const name = textAt(item, 'metadata', 'name');
    const namespace = textAt(item, 'metadata', 'namespace');
    if (textAt(item, 'kind') !== 'PersistentVolumeClaim' || !name || !namespace) continue;
    const claims = byNamespace.get(namespace) ?? new Map<string, HeldClaim>();
    claims.set(name, { size: textAt(item, 'spec', 'resources', 'requests', 'storage') ?? '', storageClass: textAt(item, 'spec', 'storageClassName') ?? '' });
    byNamespace.set(namespace, claims);
  }
  return byNamespace;
}

const heldOf = (volume: MadeVolume, held: HeldClaims): string | undefined => (volume.claim ? held.get(volume.claim)?.size : undefined);

export function sizesToApply(made: readonly MadeVolume[], held: HeldClaims, chosen: Record<string, string>, growing: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(made.flatMap((volume) => {
    const size = growing[volume.key] ?? heldOf(volume, held) ?? chosen[volume.key] ?? volume.size;
    return size ? [[volume.key, size]] : [];
  }));
}

export function disksLeftOut(spec: VolumesOf, held: HeldClaims): string[] {
  const made = new Set(specClaimsOf(spec).map((volume) => volume.claim));
  return [...held.keys()].filter((claim) => claim.startsWith(`${spec.id}-`) && claim.endsWith('-pvc') && !made.has(claim));
}

export function appVolumesOf(
  dep: { appType?: string | undefined; strategy: string; storage?: Record<string, string> | undefined },
  spec: VolumesOf | undefined,
  growing: Record<string, string> = {},
  held: HeldClaims = new Map(),
): AppVolume[] {
  const made = volumesMade(dep, spec);
  const sizes = sizesToApply(made, held, dep.storage ?? {});
  return made.map(({ key }) => ({ key, ...(sizes[key] ? { size: sizes[key] } : {}), ...(growing[key] ? { growingTo: growing[key] } : {}) }));
}

const notASize = (size: string) => `${size} is not a size: give one such as 20Gi`;

const shrinks = (asked: string, held: string | undefined): boolean => {
  const now = held === undefined ? undefined : parseQuantity(held);
  return now !== undefined && parseQuantity(asked)! < now;
};

export function storageChangeRefusal(name: string, volumes: readonly AppVolume[], asked: Record<string, string>): string | undefined {
  for (const [key, size] of Object.entries(asked)) {
    const volume = volumes.find((v) => v.key === key);
    if (!volume) {
      const kept = volumes.length ? `its volumes are ${volumes.map((v) => v.key).join(', ')}` : 'Koala resizes none of its volumes';
      return `${name} keeps no volume ${key}; ${kept}`;
    }
    if (parseQuantity(size) === undefined) return notASize(size);
    if (shrinks(size, volume.size)) return `${key} of ${name} holds ${volume.size}, and a volume can only grow: give ${volume.size} or more`;
  }
  return undefined;
}

export interface LiveClaim extends HeldClaim {
  classGrows: boolean;
}

export interface ClaimChange {
  what: string;
  machine: string;
  volume: string;
  claim: string;
  size: string;
  fixedByChart?: boolean | undefined;
  live: LiveClaim | undefined;
}

export function claimChangeRefusal(change: ClaimChange): string | undefined {
  const { live } = change;
  if (!live) return undefined;
  const asked = parseQuantity(change.size);
  const held = parseQuantity(live.size);
  if (asked === undefined) return notASize(change.size);
  if (held === undefined) return `${change.volume} of ${change.what} holds ${live.size} on ${change.machine}, a size Koala cannot read, so it is not changed`;
  if (asked === held) return undefined;
  if (asked < held) return `${change.volume} of ${change.what} holds ${live.size} on ${change.machine}, and a volume can only grow: give ${live.size} or more`;
  if (change.fixedByChart) return `${change.volume} of ${change.what} stays ${live.size}: the chart ${change.what} was deployed from sets this volume's size only when it first makes it`;
  if (!live.storageClass) return `${change.volume} of ${change.what} stays ${live.size}: ${change.machine} keeps it on no storage class, and only a storage class that lets a volume grow can grow it`;
  if (!live.classGrows) return `${change.volume} of ${change.what} stays ${live.size}: ${change.machine} keeps it on the storage class ${live.storageClass}, which does not let a volume grow`;
  return undefined;
}
