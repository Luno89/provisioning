import { IMMICH_VOLUMES } from 'cdktf-infra/immich-images';
import { NATIVE_VOLUME_SIZES } from 'cdktf-infra/volume-sizes';
import type { AppSpec } from './app-spec.js';
import { parseQuantity } from './host-memory-plan.js';

export interface AppVolume {
  key: string;
  size?: string | undefined;
  growingTo?: string | undefined;
}

export function constructVolumeKeys(appType: string, strategy: string): string[] {
  switch (appType) {
    case 'odoo':
      return strategy === 'helm' ? ['db', 'web'] : ['db'];
    case 'wordpress':
      return strategy === 'helm' ? ['db', 'web'] : ['db'];
    case 'nextcloud':
      return ['db', 'web'];
    case 'prometheus':
      return strategy === 'helm' ? ['server'] : [];
    case 'palworld':
      return ['data'];
    case 'immich':
      return Object.keys(IMMICH_VOLUMES);
    default:
      return [];
  }
}

const CONSTRUCT_CLAIMS: Readonly<Record<string, Readonly<Record<string, { claim: string; size: string }>>>> = {
  immich: IMMICH_VOLUMES,
};

function constructDefaultSizes(appType: string, strategy: string): Readonly<Record<string, string>> {
  const claims = CONSTRUCT_CLAIMS[appType];
  if (claims) return Object.fromEntries(Object.entries(claims).map(([key, made]) => [key, made.size]));
  if (strategy !== 'native') return {};
  return (NATIVE_VOLUME_SIZES as Readonly<Record<string, Readonly<Record<string, string>>>>)[appType] ?? {};
}

export interface ConstructClaim {
  key: string;
  claim: string;
  size: string;
}

export function constructClaimsOf(appType: string, storage: Record<string, string> = {}): ConstructClaim[] {
  return Object.entries(CONSTRUCT_CLAIMS[appType] ?? {}).map(([key, made]) => ({ key, claim: made.claim, size: storage[key] ?? made.size }));
}

export function specVolumesOf(spec: Pick<AppSpec, 'volumes'>, storage: Record<string, string> = {}): AppVolume[] {
  return (spec.volumes ?? [])
    .filter((v) => (v.type ?? 'persistent') === 'persistent')
    .map((v) => ({ key: v.path, size: storage[v.path] ?? v.size }));
}

export function appVolumesOf(
  dep: { appType?: string | undefined; strategy: string; storage?: Record<string, string> | undefined },
  spec: Pick<AppSpec, 'volumes'> | undefined,
  growing: Record<string, string> = {},
): AppVolume[] {
  const made = constructDefaultSizes(dep.appType ?? '', dep.strategy);
  const volumes = spec
    ? specVolumesOf(spec, dep.storage)
    : constructVolumeKeys(dep.appType ?? '', dep.strategy).map((key): AppVolume => {
      const size = dep.storage?.[key] ?? made[key];
      return size ? { key, size } : { key };
    });
  return volumes.map((volume) => (growing[volume.key] ? { ...volume, growingTo: growing[volume.key] } : volume));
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
      const kept = volumes.length ? `its volumes are ${volumes.map((v) => v.key).join(', ')}` : 'it keeps no volumes';
      return `${name} keeps no volume ${key}; ${kept}`;
    }
    if (parseQuantity(size) === undefined) return notASize(size);
    if (shrinks(size, volume.size)) return `${key} of ${name} holds ${volume.size}, and a volume can only grow: give ${volume.size} or more`;
  }
  return undefined;
}

export interface LiveClaim {
  size: string;
  storageClass: string;
  classGrows: boolean;
}

export interface ClaimChange {
  what: string;
  machine: string;
  volume: string;
  claim: string;
  size: string;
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
  if (!live.storageClass) return `${change.volume} of ${change.what} stays ${live.size}: ${change.machine} keeps it on no storage class, and only a storage class that lets a volume grow can grow it`;
  if (!live.classGrows) return `${change.volume} of ${change.what} stays ${live.size}: ${change.machine} keeps it on the storage class ${live.storageClass}, which does not let a volume grow`;
  return undefined;
}
