import { listAt, textAt, type DeploymentMetadata } from '../../platform/index.js';
import { namespaceOf } from '../lib/app-namespace.js';
import type { AppApi } from '../lib/sign-in-spec.js';
import type { ClusterAccess, Target } from './ClusterAccess.js';
import type { ClusterProxyService } from './ClusterProxyService.js';

export type ServiceHttp = (path: string, init?: RequestInit) => Promise<Response>;

export const appServiceHttp = (proxy: Pick<ClusterProxyService, 'serviceUrl'>, send: typeof fetch) =>
  async (cluster: Target, namespace: string, api: AppApi): Promise<ServiceHttp> => {
    const base = (await proxy.serviceUrl(cluster, `app-api:${namespace}/${api.service}`, { service: api.service, namespace, remotePort: api.port })).replace(/\/+$/, '');
    return (path, init) => send(`${base}${path}`, init);
  };

export const runningPodsWith = (podsJson: string, container: string): string[] =>
  listAt(JSON.parse(podsJson || '{}') as unknown, 'items')
    .filter((pod) => textAt(pod, 'status', 'phase') === 'Running' && listAt(pod, 'spec', 'containers').some((entry) => textAt(entry, 'name') === container))
    .flatMap((pod) => textAt(pod, 'metadata', 'name') ?? []);

export const execInAppPods = (access: Pick<ClusterAccess, 'kubectl'>) =>
  async (dep: Pick<DeploymentMetadata, 'name' | 'namespace' | 'clusterId'>, container: string, command: readonly string[]): Promise<void> => {
    const namespace = namespaceOf(dep);
    const pods = runningPodsWith(await access.kubectl(dep.clusterId, ['get', 'pods', '-n', namespace, '-o', 'json']), container);
    if (pods.length === 0) throw new Error(`no pod of ${dep.name} runs its ${container} container in namespace ${namespace}, so the command could not run there`);
    const failed: string[] = [];
    for (const pod of pods) {
      await access.kubectl(dep.clusterId, ['exec', '-n', namespace, pod, '-c', container, '--', ...command]).catch((err: unknown) => {
        failed.push(`${pod}: ${(err as Error).message}`);
      });
    }
    if (failed.length > 0) throw new Error(failed.join('; '));
  };
