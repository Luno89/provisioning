import { describe, expect, it } from 'vitest';
import { deploymentsSettled, releaseRollout, rolloutAcross, rolloutOf, SETUP_LABEL, stuckHook, type CrashTries } from './rollout.js';

const fresh = (): CrashTries => ({});

const NOW = Date.parse('2026-10-31T12:00:00Z');
const deployment = (name: string, revision: string, status: Record<string, number>, replicas = 1) =>
  ({ kind: 'Deployment', metadata: { name, generation: 2, annotations: { 'deployment.kubernetes.io/revision': revision } }, spec: { replicas }, status: { observedGeneration: 2, ...status } });
const replicaSet = (name: string, owner: string, revision: string) =>
  ({ kind: 'ReplicaSet', metadata: { name, annotations: { 'deployment.kubernetes.io/revision': revision }, ownerReferences: [{ kind: 'Deployment', name: owner }] } });
const pod = (name: string, owner: { kind: string; name: string }, container: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ kind: 'Pod', metadata: { name, ownerReferences: [owner], ...extra }, status: { phase: 'Running', containerStatuses: [{ name: 'c', ...container }] } });
const ready = { ready: true, state: { running: {} } };
const pulling = { ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } };

describe('how far a rollout has got', () => {
  it('is done once every workload runs its new spec on all its replicas and the old pods are gone', () => {
    const listed = { items: [
      deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }),
      replicaSet('backend-new', 'instance-backend', '3'),
      pod('backend-new-a', { kind: 'ReplicaSet', name: 'backend-new' }, ready),
      { kind: 'StatefulSet', metadata: { name: 'instance-mongo', generation: 1 }, spec: { replicas: 1 }, status: { observedGeneration: 1, currentRevision: 'm1', updateRevision: 'm1', readyReplicas: 1 } },
    ] };
    expect(rolloutOf(listed, fresh())).toEqual({ state: 'done' });
  });

  it('waits while a deployment has not updated, is not yet available, or still runs an old pod', () => {
    expect(rolloutOf({ items: [deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 0, availableReplicas: 1 })] }, fresh())).toEqual({ state: 'rolling', waiting: 'deployment/instance-backend has 0 of 1 updated' });
    expect(rolloutOf({ items: [deployment('instance-backend', '3', { replicas: 2, updatedReplicas: 1, availableReplicas: 1 })] }, fresh())).toEqual({ state: 'rolling', waiting: 'deployment/instance-backend still runs its old pods' });
    expect(rolloutOf({ items: [{ ...deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }), status: { observedGeneration: 1 } }] }, fresh())).toEqual({ state: 'rolling', waiting: 'deployment/instance-backend has not seen its new spec' });
  });

  it('waits while a statefulset rolls to its new revision', () => {
    const sts = { kind: 'StatefulSet', metadata: { name: 'instance-mongo', generation: 2 }, spec: { replicas: 1 }, status: { observedGeneration: 2, currentRevision: 'm1', updateRevision: 'm2', readyReplicas: 1 } };
    expect(rolloutOf({ items: [sts] }, fresh())).toEqual({ state: 'rolling', waiting: 'statefulset/instance-mongo is rolling out' });
  });

  it('cannot finish once a pod of the new revision is in a state that does not recover', () => {
    const listed = { items: [
      deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }),
      replicaSet('backend-new', 'instance-backend', '3'),
      pod('backend-new-a', { kind: 'ReplicaSet', name: 'backend-new' }, pulling),
    ] };
    expect(rolloutOf(listed, fresh())).toEqual({ state: 'hopeless', reason: 'backend-new-a: ImagePullBackOff' });
  });

  it('judges only the current revision\'s pods, not the old one\'s, a terminating one, or a job\'s', () => {
    const listed = { items: [
      deployment('instance-backend', '4', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }),
      replicaSet('backend-bad', 'instance-backend', '3'),
      replicaSet('backend-back', 'instance-backend', '4'),
      pod('backend-bad-a', { kind: 'ReplicaSet', name: 'backend-bad' }, pulling),
      pod('backend-back-gone', { kind: 'ReplicaSet', name: 'backend-back' }, pulling, { deletionTimestamp: '2026-10-31T11:59:00Z' }),
      pod('backend-back-a', { kind: 'ReplicaSet', name: 'backend-back' }, ready),
      pod('self-upgrade-x', { kind: 'Job', name: 'instance-self-upgrade-1' }, pulling),
    ] };
    expect(rolloutOf(listed, fresh())).toEqual({ state: 'done' });
  });

  it('judges no pod while a workload has not seen its spec, so a rollback is not taken for the revision it undoes', () => {
    const undoing = (observedGeneration: number) => ({ items: [
      { ...deployment('instance-temporal', '7', { replicas: 1, updatedReplicas: 0, availableReplicas: 0 }), metadata: { name: 'instance-temporal', generation: 9, annotations: { 'deployment.kubernetes.io/revision': '7' } }, status: { observedGeneration, replicas: 1, updatedReplicas: 1, availableReplicas: 1 } },
      replicaSet('temporal-broken', 'instance-temporal', '7'),
      pod('temporal-broken-a', { kind: 'ReplicaSet', name: 'temporal-broken' }, pulling),
    ] });
    expect(rolloutOf(undoing(8), fresh())).toEqual({ state: 'rolling', waiting: 'deployment/instance-temporal has not seen its new spec' });
    expect(rolloutOf(undoing(9), fresh())).toEqual({ state: 'hopeless', reason: 'temporal-broken-a: ImagePullBackOff' });
  });

  it('waits while none of its workloads exists yet, unless told an empty place has nothing to wait for', () => {
    expect(rolloutOf({ items: [] }, fresh())).toEqual({ state: 'rolling', waiting: 'none of its workloads is there yet' });
    expect(rolloutOf({ items: [] }, fresh(), { none: 'done' })).toEqual({ state: 'done' });
  });

  it('waits while a daemonset has not updated or made available its pod on every node, and judges its pods', () => {
    const daemonSet = (status: Record<string, number>) => ({ kind: 'DaemonSet', metadata: { name: 'node-exporter', generation: 1 }, status: { observedGeneration: 1, desiredNumberScheduled: 2, ...status } });
    expect(rolloutOf({ items: [daemonSet({ updatedNumberScheduled: 1, numberAvailable: 1 })] }, fresh())).toEqual({ state: 'rolling', waiting: 'daemonset/node-exporter has 1 of 2 updated' });
    expect(rolloutOf({ items: [daemonSet({ updatedNumberScheduled: 2, numberAvailable: 1 })] }, fresh())).toEqual({ state: 'rolling', waiting: 'daemonset/node-exporter has 1 of 2 available' });
    expect(rolloutOf({ items: [daemonSet({ updatedNumberScheduled: 2, numberAvailable: 2 })] }, fresh())).toEqual({ state: 'done' });
    expect(rolloutOf({ items: [daemonSet({ updatedNumberScheduled: 2, numberAvailable: 1 }), pod('node-exporter-a', { kind: 'DaemonSet', name: 'node-exporter' }, pulling)] }, fresh())).toEqual({ state: 'hopeless', reason: 'node-exporter-a: ImagePullBackOff' });
  });

  it('cannot finish, saying why, when the cluster refuses to make a deployment\'s pods', () => {
    const refusal = { type: 'ReplicaFailure', status: 'True', reason: 'FailedCreate', message: 'pods "books-7c9d-x" is forbidden: exceeded quota: books, requested: limits.memory=2Gi' };
    const listed = { items: [
      deployment('books', '1', { replicas: 0, updatedReplicas: 0, availableReplicas: 0 }),
      { ...replicaSet('books-7c9d', 'books', '1'), status: { conditions: [refusal] } },
    ] };
    expect(rolloutOf(listed, fresh())).toEqual({ state: 'hopeless', reason: 'books cannot make its pods: pods "books-7c9d-x" is forbidden: exceeded quota: books, requested: limits.memory=2Gi' });
    const onTheDeployment = { items: [{ ...deployment('books', '1', { replicas: 0, updatedReplicas: 0, availableReplicas: 0 }), status: { observedGeneration: 2, conditions: [refusal] } }] };
    expect(rolloutOf(onTheDeployment, fresh()).state).toBe('hopeless');
    const settled = { items: [deployment('books', '1', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }), { ...replicaSet('books-7c9d', 'books', '1'), status: { conditions: [{ ...refusal, status: 'False' }] } }] };
    expect(rolloutOf(settled, fresh())).toEqual({ state: 'done' });
  });

  it('says why a pod waits when the scheduler has found no room for it, which may still come', () => {
    const unplaced = { ...pod('backend-new-a', { kind: 'ReplicaSet', name: 'backend-new' }, {}), status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/1 nodes are available: 1 Insufficient memory.' }] } };
    const listed = { items: [deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }), replicaSet('backend-new', 'instance-backend', '3'), unplaced] };
    expect(rolloutOf(listed, fresh())).toEqual({ state: 'rolling', waiting: 'deployment/instance-backend has 0 of 1 available; backend-new-a waits for room: 0/1 nodes are available: 1 Insufficient memory.' });
  });

  it('across several places is hopeless if any is, rolling if any still is, and done once all are', () => {
    const done = { items: [deployment('a', '1', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 })] };
    const rolling = { items: [deployment('b', '1', { replicas: 1, updatedReplicas: 0, availableReplicas: 0 })] };
    const hopeless = { items: [deployment('c', '1', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }), replicaSet('c-1', 'c', '1'), pod('c-1-a', { kind: 'ReplicaSet', name: 'c-1' }, pulling)] };
    expect(rolloutAcross([done, rolling, hopeless], fresh()).state).toBe('hopeless');
    expect(rolloutAcross([done, rolling], fresh())).toEqual({ state: 'rolling', waiting: 'deployment/b has 0 of 1 updated' });
    expect(rolloutAcross([done, { items: [] }], fresh(), { none: 'done' })).toEqual({ state: 'done' });
  });
});

describe('a container that crash-loops while the rest of its stack comes up', () => {
  const at = (time: string) => `2026-10-31T${time}Z`;
  const statefulSet = (name: string, readyReplicas: number) => ({ kind: 'StatefulSet', metadata: { name, generation: 1 }, spec: { replicas: 1 }, status: { observedGeneration: 1, currentRevision: 'p1', updateRevision: 'p1', readyReplicas } });
  const database = (readySince?: string) => ({
    kind: 'Pod',
    metadata: { name: 'gitea-postgresql-0', labels: { 'controller-revision-hash': 'p1' }, ownerReferences: [{ kind: 'StatefulSet', name: 'gitea-postgresql' }] },
    status: { phase: 'Running', conditions: [{ type: 'Ready', status: readySince ? 'True' : 'False', lastTransitionTime: readySince ?? at('11:59:40') }], containerStatuses: [{ name: 'postgresql', ready: readySince !== undefined, state: { running: {} } }] },
  });
  const gitea = (init: Record<string, unknown>) => ({
    kind: 'Pod',
    metadata: { name: 'gitea-a', ownerReferences: [{ kind: 'ReplicaSet', name: 'gitea-1' }] },
    status: { phase: 'Pending', initContainerStatuses: [{ name: 'configure-gitea', ...init }], containerStatuses: [{ name: 'gitea', ready: false, state: { waiting: { reason: 'PodInitializing' } } }] },
  });
  const crashed = (finishedAt: string, restartCount = 2) => ({ ready: false, restartCount, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 1, finishedAt } } });
  const stack = (giteaAvailable: number, databaseReady: number, giteaPod: Record<string, unknown>, databasePod: Record<string, unknown>) => ({ items: [
    deployment('gitea', '1', { replicas: 1, updatedReplicas: 1, availableReplicas: giteaAvailable }),
    replicaSet('gitea-1', 'gitea', '1'),
    giteaPod,
    statefulSet('gitea-postgresql', databaseReady),
    databasePod,
  ] });
  const settled = { ...gitea({}), status: { phase: 'Running', initContainerStatuses: [{ name: 'configure-gitea', ready: true, state: { terminated: { exitCode: 0 } } }], containerStatuses: [{ name: 'gitea', ready: true, state: { running: {} } }] } };

  it('waits on the database it may be waiting for, then finishes once its next try succeeds', () => {
    const tries = fresh();
    expect(rolloutOf(stack(0, 0, gitea(crashed(at('11:59:50'))), database()), tries)).toEqual({ state: 'rolling', waiting: 'deployment/gitea has 0 of 1 available; gitea-a (init container configure-gitea) restarts while statefulset/gitea-postgresql has 0 of 1 ready' });
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('11:59:50'))), database(at('11:59:55'))), tries)).toEqual({ state: 'rolling', waiting: 'deployment/gitea has 0 of 1 available; gitea-a (init container configure-gitea) restarts, and is watched for its next try now that statefulset/gitea-postgresql is available' });
    expect(rolloutOf(stack(1, 1, settled, database(at('11:59:55'))), tries)).toEqual({ state: 'done' });
  });

  it('waits while the database it may be waiting for is in another place of the same apply', () => {
    const app = { items: [deployment('gitea', '1', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }), replicaSet('gitea-1', 'gitea', '1'), gitea(crashed(at('11:59:50')))] };
    const data = { items: [statefulSet('gitea-postgresql', 0), database()] };
    expect(rolloutAcross([app, data], fresh()).state).toBe('rolling');
  });

  it('gets another try when it crashes once after its database became available, and finishes when that try succeeds', () => {
    const tries = fresh();
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:00:30'), 1)), database(at('11:59:55'))), tries)).toEqual({ state: 'rolling', waiting: 'deployment/gitea has 0 of 1 available; gitea-a (init container configure-gitea) crashed 1 of 3 tries since statefulset/gitea-postgresql became available' });
    expect(rolloutOf(stack(1, 1, settled, database(at('11:59:55'))), tries)).toEqual({ state: 'done' });
  });

  it('cannot finish, saying why, once it has crashed on three tries with nothing else changing', () => {
    const tries = fresh();
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:00:30'), 1)), database(at('11:59:55'))), tries).state).toBe('rolling');
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:00:50'), 2)), database(at('11:59:55'))), tries)).toEqual({ state: 'rolling', waiting: 'deployment/gitea has 0 of 1 available; gitea-a (init container configure-gitea) crashed 2 of 3 tries since statefulset/gitea-postgresql became available' });
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:01:30'), 3)), database(at('11:59:55'))), tries)).toEqual({ state: 'hopeless', reason: 'gitea-a (init container configure-gitea): CrashLoopBackOff, on 3 tries since statefulset/gitea-postgresql became available' });
  });

  it('counts the tries it crashed on between two looks, however far apart they are', () => {
    const tries = fresh();
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:00:30'), 1)), database(at('11:59:55'))), tries).state).toBe('rolling');
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:02:30'), 3)), database(at('11:59:55'))), tries).state).toBe('hopeless');
  });

  it('counts its tries again from the start when what it may wait for changes', () => {
    const tries = fresh();
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:00:30'), 1)), database(at('11:59:55'))), tries).state).toBe('rolling');
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:00:50'), 2)), database(at('11:59:55'))), tries).state).toBe('rolling');
    expect(rolloutOf(stack(0, 1, gitea(crashed(at('12:01:30'), 3)), database(at('12:01:00'))), tries)).toEqual({ state: 'rolling', waiting: 'deployment/gitea has 0 of 1 available; gitea-a (init container configure-gitea) crashed 1 of 3 tries since statefulset/gitea-postgresql became available' });
  });

  it('cannot finish when it crash-loops alone on three tries, with nothing else of its apply to wait for', () => {
    const alone = (finishedAt: string, restarts: number) => ({ items: [deployment('gitea', '1', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }), replicaSet('gitea-1', 'gitea', '1'), gitea(crashed(finishedAt, restarts))] });
    const tries = fresh();
    expect(rolloutOf(alone(at('11:59:50'), 1), tries)).toEqual({ state: 'rolling', waiting: 'deployment/gitea has 0 of 1 available; gitea-a (init container configure-gitea) crashed 1 of 3 tries' });
    expect(rolloutOf(alone(at('12:00:10'), 2), tries).state).toBe('rolling');
    expect(rolloutOf(alone(at('12:00:50'), 3), tries)).toEqual({ state: 'hopeless', reason: 'gitea-a (init container configure-gitea): CrashLoopBackOff, on 3 tries' });
  });

  it('cannot finish at once when its image is refused, whatever else is still coming up', () => {
    expect(rolloutOf(stack(0, 0, gitea({ ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } }), database()), fresh()).state).toBe('hopeless');
  });

  it('a setup Job that crash-loops waits while a workload of its release comes up, and cannot finish once it crashes on three tries after all are available', () => {
    const seed = { kind: 'Job', metadata: { name: 'instance-seed-4', labels: { [SETUP_LABEL]: 'seed' } }, status: { active: 1 } };
    const seedPod = (finishedAt: string, restarts = 2) => ({ kind: 'Pod', metadata: { name: 'seed-x', ownerReferences: [{ kind: 'Job', name: 'instance-seed-4' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'seed', ...crashed(finishedAt, restarts) }] } });
    const release = (ready: number, pod: Record<string, unknown>, readySince?: string) => ({ items: [statefulSet('gitea-postgresql', ready), database(readySince), seed, pod] });
    const tries = fresh();
    expect(releaseRollout(release(0, seedPod(at('11:59:50'))), tries)).toEqual({ state: 'rolling', waiting: ['statefulset/gitea-postgresql has 0 of 1 ready', 'job/instance-seed-4 runs; seed-x restarts while statefulset/gitea-postgresql has 0 of 1 ready'] });
    expect(releaseRollout(release(1, seedPod(at('12:00:30'), 1), at('11:59:55')), tries)).toEqual({ state: 'rolling', waiting: ['job/instance-seed-4 runs; seed-x crashed 1 of 3 tries since statefulset/gitea-postgresql became available'] });
    expect(releaseRollout(release(1, seedPod(at('12:01:30'), 3), at('11:59:55')), tries)).toEqual({ state: 'hopeless', reason: 'job/instance-seed-4: seed-x: CrashLoopBackOff, on 3 tries since statefulset/gitea-postgresql became available', job: 'instance-seed-4' });
  });
});

describe('a chart\'s hook that can never finish', () => {
  const hook = (name: string, made: string) => ({ kind: 'Job', metadata: { name, creationTimestamp: made, annotations: { 'helm.sh/hook': 'pre-install' } } });
  const since = Date.parse('2026-10-31T11:00:00Z');

  it('is named once a pod of a hook made since the apply began is in a state that does not recover', () => {
    const listed = { items: [hook('admission-create', '2026-10-31T11:00:05Z'), pod('admission-create-x', { kind: 'Job', name: 'admission-create' }, pulling)] };
    expect(stuckHook(listed, since, fresh(), NOW)).toBe('the chart\'s admission-create-x: ImagePullBackOff');
  });

  it('is named once a pod of a hook made since the apply began has crashed on three tries', () => {
    const crashing = (restartCount: number) => ({ ready: false, restartCount, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 1, finishedAt: '2026-10-31T11:59:00Z' } } });
    const listed = (restarts: number) => ({ items: [hook('admission-create', '2026-10-31T11:00:05Z'), pod('admission-create-x', { kind: 'Job', name: 'admission-create' }, crashing(restarts))] });
    const tries = fresh();
    expect(stuckHook(listed(1), since, tries, NOW)).toBeUndefined();
    expect(stuckHook(listed(2), since, tries, NOW)).toBeUndefined();
    expect(stuckHook(listed(3), since, tries, NOW)).toBe('the chart\'s admission-create-x: CrashLoopBackOff, on 3 tries');
  });

  it('is not named for a hook still starting, an older hook, or a job that is no hook', () => {
    const starting = { ready: false, state: { waiting: { reason: 'ContainerCreating' } } };
    expect(stuckHook({ items: [hook('admission-create', '2026-10-31T11:00:05Z'), pod('a', { kind: 'Job', name: 'admission-create' }, starting)] }, since, fresh(), NOW)).toBeUndefined();
    expect(stuckHook({ items: [hook('admission-create', '2026-10-31T10:00:00Z'), pod('a', { kind: 'Job', name: 'admission-create' }, pulling)] }, since, fresh(), NOW)).toBeUndefined();
    expect(stuckHook({ items: [{ kind: 'Job', metadata: { name: 'backup', creationTimestamp: '2026-10-31T11:00:05Z' } }, pod('b', { kind: 'Job', name: 'backup' }, pulling)] }, since, fresh(), NOW)).toBeUndefined();
  });
});

describe('how far a release of a chart has got, its setup Jobs included', () => {
  const job = (name: string, step: string, status: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    ({ kind: 'Job', metadata: { name, labels: { [SETUP_LABEL]: step }, ...extra }, status });
  const failedJob = (name: string, step: string, message: string, extra: Record<string, unknown> = {}) =>
    job(name, step, { failed: 1, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded', message }] }, extra);
  const running = { ready: false, state: { running: {} } };
  const backend = deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 });

  it('is done once every workload is rolled out and every setup Job it holds has succeeded', () => {
    const listed = { items: [backend, job('instance-seed-4', 'seed', { succeeded: 1 }), job('instance-platform-services-4', 'platform-services', { conditions: [{ type: 'Complete', status: 'True' }] })] };
    expect(releaseRollout(listed, fresh())).toEqual({ state: 'done' });
  });

  it('names every workload and Job still waiting, each with what it waits on', () => {
    const listed = { items: [
      deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }),
      { kind: 'StatefulSet', metadata: { name: 'instance-mongo-stores', generation: 1 }, spec: { replicas: 1 }, status: { observedGeneration: 1, readyReplicas: 0 } },
      job('instance-platform-services-4', 'platform-services', { active: 1 }),
      pod('platform-services-x', { kind: 'Job', name: 'instance-platform-services-4' }, running),
      job('instance-seed-4', 'seed'),
    ] };
    expect(releaseRollout(listed, fresh())).toEqual({ state: 'rolling', waiting: [
      'deployment/instance-backend has 0 of 1 available',
      'statefulset/instance-mongo-stores has 0 of 1 ready',
      'job/instance-platform-services-4 runs',
      'job/instance-seed-4 has not started',
    ] });
  });

  it('judges only the setup Jobs the release holds now, not one being removed with an earlier revision, nor the self-upgrade\'s', () => {
    const listed = { items: [
      backend,
      failedJob('instance-seed-3', 'seed', 'Job has reached the specified backoff limit', { deletionTimestamp: '2026-10-31T11:59:00Z' }),
      { kind: 'Job', metadata: { name: 'instance-self-upgrade-29000' }, status: { active: 1 } },
      job('instance-seed-4', 'seed', { succeeded: 1 }),
    ] };
    expect(releaseRollout(listed, fresh())).toEqual({ state: 'done' });
  });

  it('cannot finish once a setup Job of the revision has failed, naming the Job and why', () => {
    const listed = { items: [backend, failedJob('instance-seed-4', 'seed', 'Job has reached the specified backoff limit')] };
    expect(releaseRollout(listed, fresh())).toEqual({ state: 'hopeless', reason: 'job/instance-seed-4 failed: Job has reached the specified backoff limit', job: 'instance-seed-4' });
  });

  it('cannot finish once a setup Job\'s pod is in a state that does not recover, or a workload\'s is', () => {
    const pulled = { items: [backend, job('instance-seed-4', 'seed', { active: 1 }), pod('seed-x', { kind: 'Job', name: 'instance-seed-4' }, pulling)] };
    expect(releaseRollout(pulled, fresh())).toEqual({ state: 'hopeless', reason: 'job/instance-seed-4: seed-x: ImagePullBackOff', job: 'instance-seed-4' });
    const workload = { items: [deployment('instance-backend', '3', { replicas: 1, updatedReplicas: 1, availableReplicas: 0 }), replicaSet('backend-new', 'instance-backend', '3'), pod('backend-new-a', { kind: 'ReplicaSet', name: 'backend-new' }, pulling)] };
    expect(releaseRollout(workload, fresh())).toEqual({ state: 'hopeless', reason: 'backend-new-a: ImagePullBackOff' });
  });

  it('says a Job waits for room when the scheduler has not placed its pod', () => {
    const unplaced = { ...pod('seed-x', { kind: 'Job', name: 'instance-seed-4' }, {}), status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', message: '0/1 nodes are available: 1 Insufficient cpu.' }] } };
    expect(releaseRollout({ items: [backend, job('instance-seed-4', 'seed', { active: 1 }), unplaced] }, fresh()))
      .toEqual({ state: 'rolling', waiting: ['job/instance-seed-4 waits for room: 0/1 nodes are available: 1 Insufficient cpu.'] });
  });
});

describe('waiting until named component deployments have replaced every old pod', () => {
  const componentDeployment = (component: string, revision: string, status: Record<string, number>) => ({
    ...deployment(`instance-${component}`, revision, status),
    spec: { replicas: 1, selector: { matchLabels: { 'app.kubernetes.io/component': component } } },
  });
  const componentPod = (component: string, name: string, rs: string, extra: Record<string, unknown> = {}, phase = 'Running') => ({
    kind: 'Pod',
    metadata: { name, labels: { 'app.kubernetes.io/component': component }, ownerReferences: [{ kind: 'ReplicaSet', name: rs }], ...extra },
    status: { phase, containerStatuses: [{ name: component, ...ready }] },
  });

  const settled = (components: readonly string[]) => components.flatMap((component) => [
    componentDeployment(component, '2', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }),
    replicaSet(`${component}-rev2`, `instance-${component}`, '2'),
    componentPod(component, `${component}-rev2-a`, `${component}-rev2`),
  ]);

  it('is done once every named component is updated, available and runs only pods of its current replica set', () => {
    expect(deploymentsSettled({ items: settled(['backend', 'worker-engine', 'worker-cluster']) }, ['backend', 'worker-engine', 'worker-cluster']))
      .toEqual({ done: true });
  });

  it('waits while a component is missing, still rolling, or still has an old pod stopping', () => {
    expect(deploymentsSettled({ items: settled(['backend']) }, ['backend', 'worker-engine']))
      .toEqual({ waiting: 'deployment for worker-engine is not listed yet' });
    expect(deploymentsSettled({
      items: [
        ...settled(['backend']),
        componentDeployment('worker-engine', '2', { replicas: 2, updatedReplicas: 1, availableReplicas: 1 }),
        replicaSet('worker-engine-rev2', 'instance-worker-engine', '2'),
        componentPod('worker-engine', 'worker-engine-rev2-a', 'worker-engine-rev2'),
      ],
    }, ['backend', 'worker-engine'])).toEqual({ waiting: 'deployment/instance-worker-engine still runs its old pods' });
    expect(deploymentsSettled({
      items: [
        ...settled(['backend', 'worker-engine']),
        replicaSet('backend-rev1', 'instance-backend', '1'),
        componentPod('backend', 'backend-rev1-old', 'backend-rev1', { deletionTimestamp: '2026-12-17T06:27:26Z' }),
      ],
    }, ['backend', 'worker-engine'])).toEqual({ waiting: 'deployment/instance-backend still has old pod backend-rev1-old stopping' });
  });

  it('ignores already finished pods of an older replica set and waits when no current pod is listed yet', () => {
    expect(deploymentsSettled({
      items: [
        ...settled(['backend']),
        componentPod('backend', 'backend-rev1-done', 'backend-rev1', {}, 'Succeeded'),
      ],
    }, ['backend'])).toEqual({ done: true });
    expect(deploymentsSettled({
      items: [
        componentDeployment('backend', '2', { replicas: 1, updatedReplicas: 1, availableReplicas: 1 }),
        replicaSet('backend-rev2', 'instance-backend', '2'),
      ],
    }, ['backend'])).toEqual({ waiting: 'deployment/instance-backend has no current pod yet' });
  });
});
