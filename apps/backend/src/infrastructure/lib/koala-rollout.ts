import type { Judged } from '@koala/engine-core/until';
import { apiPath } from '@koala/engine-core/url-path';
import { deploymentsSettled, type Listed, type Resource } from '@koala/provision';

export const KOALA_INSTANCE_PART_OF = 'nowrinkles-instance';

export const KOALA_SETUP_COMPONENTS = ['backend', 'worker-engine', 'worker-cluster'] as const;

export function koalaRolloutResources(namespace: string): Resource[] {
  const labelSelector = `app.kubernetes.io/part-of=${KOALA_INSTANCE_PART_OF}`;
  return [
    { kind: 'Deployment', path: apiPath`/apis/apps/v1/namespaces/${namespace}/deployments`, labelSelector },
    { kind: 'ReplicaSet', path: apiPath`/apis/apps/v1/namespaces/${namespace}/replicasets`, labelSelector },
    { kind: 'Pod', path: apiPath`/api/v1/namespaces/${namespace}/pods`, labelSelector },
  ];
}

export function koalaRolledOut(listed: Listed): Judged<true> {
  return deploymentsSettled(listed, KOALA_SETUP_COMPONENTS);
}
