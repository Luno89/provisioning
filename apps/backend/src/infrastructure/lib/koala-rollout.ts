import type { Judged } from '@koala/engine-core/until';
import { deploymentsSettled, type Listed, type Resource } from '@koala/provision';

export const KOALA_INSTANCE_PART_OF = 'nowrinkles-instance';

export const KOALA_SETUP_COMPONENTS = ['backend', 'worker-engine', 'worker-cluster'] as const;

export function koalaRolloutResources(namespace: string): Resource[] {
  const inNamespace = encodeURIComponent(namespace);
  const labelSelector = `app.kubernetes.io/part-of=${KOALA_INSTANCE_PART_OF}`;
  return [
    { kind: 'Deployment', path: `/apis/apps/v1/namespaces/${inNamespace}/deployments`, labelSelector },
    { kind: 'ReplicaSet', path: `/apis/apps/v1/namespaces/${inNamespace}/replicasets`, labelSelector },
    { kind: 'Pod', path: `/api/v1/namespaces/${inNamespace}/pods`, labelSelector },
  ];
}

export function koalaRolledOut(listed: Listed): Judged<true> {
  return deploymentsSettled(listed, KOALA_SETUP_COMPONENTS);
}
