import { sanitizeNamespace } from '../../models/lib/model-registry.js';
import { cacheFolderProblem } from '../../models/lib/tabby-cache-path.js';
import { listAt, textAt } from '../../platform/lib/json-shapes.js';
import { CLI_CEILING } from '../../platform/lib/activity-liveness.js';
import type { HeldClaims } from './app-volumes.js';
import { unnamedModelRefusal } from './deploy-request.js';

const NAMESPACE_MAX = 63;

export const namespaceOf = (dep: { name: string; namespace?: string | undefined }): string => dep.namespace || sanitizeNamespace(dep.name);

export function newAppNamespace(name: string, id: string): string {
  const tag = id.replace(/-/g, '').slice(0, 6).toLowerCase();
  const room = NAMESPACE_MAX - tag.length - 1;
  const base = sanitizeNamespace(name).slice(0, room).replace(/-+$/, '') || 'app';
  return `${base}-${tag}`;
}

export const namespacesByName = (listJson: string): Map<string, unknown> =>
  new Map(listAt(JSON.parse(listJson) as unknown, 'items').filter((item) => !textAt(item, 'metadata', 'namespace')).map((item) => [textAt(item, 'metadata', 'name') ?? '', item]));

export type AppListing = { checked: true; onCluster: boolean } | { checked: false; why: string };

export type ClusterRead = { namespaces: ReadonlySet<string>; claims: ReadonlyMap<string, HeldClaims> } | { unread: string };

export const listingOf = (dep: { name: string; namespace?: string | undefined }, read: ClusterRead): AppListing =>
  'unread' in read ? { checked: false, why: read.unread } : { checked: true, onCluster: read.namespaces.has(namespaceOf(dep)) };

export function removalHoldOf(namespace: unknown): string | undefined {
  if (textAt(namespace, 'status', 'phase') !== 'Terminating') return undefined;
  const held = listAt(namespace, 'status', 'conditions')
    .filter((condition) => textAt(condition, 'status') === 'True')
    .map((condition) => textAt(condition, 'message') || textAt(condition, 'type') || '')
    .filter(Boolean);
  return held.length > 0 ? `it is being removed, and Kubernetes is waiting on: ${held.join('; ')}` : undefined;
}

export const missingNamespaceReason = (namespace: string): string =>
  `its namespace ${namespace} is not on its cluster, so nothing of it runs there; destroy the app or deploy it again`;

export const sameOwner = (a: { ownerId?: string | undefined }, ownerId: string | undefined): boolean => (a.ownerId ?? undefined) === (ownerId ?? undefined);

export const MADE_BY_KOALA_APP_TYPES: ReadonlySet<string> = new Set(['gitapp', 'odoo-project']);

export function deployRequestFrom(body: unknown): { request: Record<string, unknown> } | { problem: string } {
  const { namespace: _namespace, id: _id, ...request } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (typeof request.appType === 'string' && MADE_BY_KOALA_APP_TYPES.has(request.appType)) {
    return { problem: `a ${request.appType} app is made by Koala from its project, never deployed by hand` };
  }
  const cache = cacheFolderProblem(request.tabbyCachePvc) ?? cacheFolderProblem(request.vllmCachePvc) ?? cacheFolderProblem(request.radianceCachePvc);
  if (cache) return { problem: cache };
  const model = unnamedModelRefusal(request.appType, request);
  if (model) return { problem: model };
  return { request };
}

export function platformNamespaceProblem(namespace: string, platform: ReadonlySet<string>): string | undefined {
  return platform.has(namespace) || namespace === 'default' || namespace.startsWith('kube-')
    ? `${namespace} is the platform's own namespace, so this app is not destroyed there; nothing was deleted`
    : undefined;
}

const POD_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

export function podLogTarget(dep: { name: string; namespace?: string | undefined }, asked: { podName?: unknown; namespace?: unknown }): { namespace: string; podName: string } | undefined {
  const namespace = namespaceOf(dep);
  if (asked.namespace !== undefined && asked.namespace !== '' && asked.namespace !== namespace) return undefined;
  if (typeof asked.podName !== 'string' || !POD_NAME.test(asked.podName)) return undefined;
  return { namespace, podName: asked.podName };
}

export async function removeNamespace(kubectl: (args: string[]) => Promise<unknown>, namespace: string): Promise<void> {
  await kubectl(['delete', 'namespace', namespace, '--ignore-not-found=true', '--wait=false']);
  await kubectl(['wait', '--for=delete', `namespace/${namespace}`, `--timeout=${CLI_CEILING}`]);
}
