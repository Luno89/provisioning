import { describe, expect, it } from 'vitest';
import { KOALA_INSTANCE_PART_OF, KOALA_SETUP_COMPONENTS, koalaRolledOut, koalaRolloutResources } from './koala-rollout.js';

const deployment = (component: string, revision: string, status: Record<string, number>) => ({
  kind: 'Deployment',
  metadata: { name: `instance-${component}`, generation: 2, annotations: { 'deployment.kubernetes.io/revision': revision } },
  spec: { replicas: 1, selector: { matchLabels: { 'app.kubernetes.io/component': component } } },
  status: { observedGeneration: 2, ...status },
});
const replicaSet = (component: string, revision: string) => ({
  kind: 'ReplicaSet',
  metadata: { name: `${component}-rev${revision}`, annotations: { 'deployment.kubernetes.io/revision': revision }, ownerReferences: [{ kind: 'Deployment', name: `instance-${component}` }] },
});
const pod = (component: string, revision: string, name: string, extra: Record<string, unknown> = {}) => ({
  kind: 'Pod',
  metadata: { name, labels: { 'app.kubernetes.io/component': component }, ownerReferences: [{ kind: 'ReplicaSet', name: `${component}-rev${revision}` }], ...extra },
  status: { phase: 'Running' },
});

describe('waiting for Koala\'s own rollout before setting up a revision', () => {
  it('watches the instance namespace\'s deployments, replica sets and pods for the instance part-of label', () => {
    expect(KOALA_SETUP_COMPONENTS).toEqual(['backend', 'worker-engine', 'worker-cluster']);
    expect(koalaRolloutResources('nowrinkles')).toEqual([
      { kind: 'Deployment', path: '/apis/apps/v1/namespaces/nowrinkles/deployments', labelSelector: `app.kubernetes.io/part-of=${KOALA_INSTANCE_PART_OF}` },
      { kind: 'ReplicaSet', path: '/apis/apps/v1/namespaces/nowrinkles/replicasets', labelSelector: `app.kubernetes.io/part-of=${KOALA_INSTANCE_PART_OF}` },
      { kind: 'Pod', path: '/api/v1/namespaces/nowrinkles/pods', labelSelector: `app.kubernetes.io/part-of=${KOALA_INSTANCE_PART_OF}` },
    ]);
  });

  it('waits until backend, worker-engine and worker-cluster have replaced every old pod', () => {
    const rev2 = KOALA_SETUP_COMPONENTS.flatMap((component) => [
      deployment(component, '2', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }),
      replicaSet(component, '2'),
      pod(component, '2', `${component}-rev2-pod`),
    ]);
    expect(koalaRolledOut({ items: rev2 })).toEqual({ done: true });
    expect(koalaRolledOut({
      items: [
        ...rev2,
        replicaSet('worker-engine', '1'),
        pod('worker-engine', '1', 'worker-engine-rev1-pod', { deletionTimestamp: '2026-12-17T06:27:26Z' }),
      ],
    })).toEqual({ waiting: 'deployment/instance-worker-engine still has old pod worker-engine-rev1-pod stopping' });
  });
});
