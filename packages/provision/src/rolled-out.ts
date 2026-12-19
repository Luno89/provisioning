import { until, type Judge } from '@koala/engine-core/until';
import { apiPath } from '@koala/engine-core/url-path';
import { informers, type ClusterWatch, type Item, type Listed, type Resource } from './informer.js';

const WORKLOAD_KINDS = [
  { api: '/apis/apps/v1', plural: 'deployments', kind: 'Deployment' },
  { api: '/apis/apps/v1', plural: 'statefulsets', kind: 'StatefulSet' },
  { api: '/apis/apps/v1', plural: 'daemonsets', kind: 'DaemonSet' },
  { api: '/apis/apps/v1', plural: 'replicasets', kind: 'ReplicaSet' },
  { api: '/apis/batch/v1', plural: 'jobs', kind: 'Job' },
  { api: '/api/v1', plural: 'pods', kind: 'Pod' },
] as const;

export function workloadResources(namespace: string, labelSelector: string): Resource[] {
  return WORKLOAD_KINDS.map(({ api, plural, kind }) => ({ kind, path: api + apiPath`/namespaces/${namespace}/${plural}`, labelSelector }));
}

export function rolledOut<R>(cluster: ClusterWatch, what: string, resources: readonly Resource[], judge: Judge<Listed, R>, say?: (waiting: string) => void, signal?: AbortSignal): Promise<R> {
  return until(what, informers(cluster, resources), judge, say, signal);
}

export const CRDS: Resource = { kind: 'CustomResourceDefinition', path: '/apis/apiextensions.k8s.io/v1/customresourcedefinitions' };

interface CrdState { status?: { conditions?: Array<{ type?: string; status?: string; reason?: string; message?: string }> } }

export function crdsEstablished(names: readonly string[]): Judge<Listed, true> {
  return (listed) => {
    const found = new Map(listed.items.map((item) => [item.metadata?.name ?? '', item as Item & CrdState]));
    const left: string[] = [];
    for (const name of names) {
      const crd = found.get(name);
      if (!crd) { left.push(`${name} is not there yet`); continue; }
      const conditions = crd.status?.conditions ?? [];
      const refused = conditions.find((condition) => condition.type === 'NamesAccepted' && condition.status === 'False');
      if (refused) return { hopeless: `${name} cannot be established: ${refused.message ?? refused.reason ?? 'its names were not accepted'}` };
      if (!conditions.some((condition) => condition.type === 'Established' && condition.status === 'True')) left.push(`${name} is not established yet`);
    }
    return left.length ? { waiting: left.join('; ') } : { done: true };
  };
}

export const establishedCrds = (cluster: ClusterWatch, names: readonly string[], say?: (waiting: string) => void): Promise<true> =>
  rolledOut(cluster, `${names.join(', ')} to be established`, [CRDS], crdsEstablished(names), say);
