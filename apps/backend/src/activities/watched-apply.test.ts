import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { scriptedRollout, type Snapshot } from '@koala/provision/testing';
import type { ClusterWatch, Watch } from '@koala/provision';
import type { ClusterAccess, InfrastructureService, Reach } from '../infrastructure/index.js';
import { applyWatched, CannotRollOut, finalWhenCannotRollOut, untilRolledOut } from './watched-apply.js';

const DESK: Reach = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1' };

const exporter = (namespace: string, available: number) => ({ kind: 'Deployment', metadata: { name: 'exporter', namespace, generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: available } });
const set = (namespace: string) => ({ kind: 'ReplicaSet', metadata: { name: 'exporter-1', namespace, annotations: { 'deployment.kubernetes.io/revision': '1' }, ownerReferences: [{ kind: 'Deployment', name: 'exporter' }] } });
const pod = (namespace: string, state: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: 'exporter-1-a', namespace, ownerReferences: [{ kind: 'ReplicaSet', name: 'exporter-1' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'c', ...state }] } });
const starting = (namespace: string) => [exporter(namespace, 0), set(namespace), pod(namespace, { ready: false, state: { waiting: { reason: 'ContainerCreating' } } })];
const running = (namespace: string) => [exporter(namespace, 1), set(namespace), pod(namespace, { ready: true, state: { running: {} } })];
const pulling = (namespace: string) => [exporter(namespace, 0), set(namespace), pod(namespace, { ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } })];
const other = { kind: 'Deployment', metadata: { name: 'pipelines', namespace: 'webui', generation: 1 }, spec: { replicas: 1 }, status: { observedGeneration: 1, updatedReplicas: 0, availableReplicas: 0 } };
const items = (...all: object[]): Snapshot => ({ items: all });

function on(cluster: ClusterWatch, deploy?: InfrastructureService['deploy']) {
  const access = mock<ClusterAccess>();
  const reached: unknown[] = [];
  access.chartCluster.mockImplementation((target) => {
    reached.push(target);
    return { ...cluster, helm: async () => '' };
  });
  const infra = mock<InfrastructureService>();
  infra.deploy.mockImplementation(deploy ?? (async () => ({ stdout: '', logFile: '' })));
  return { access, infra, reached };
}

const refusing = (said: string): ClusterWatch => ({
  kubectl: async () => { throw new Error(`Error from server (Forbidden): ${said}`); },
  watch: async (): Promise<Watch> => { throw new Error('a refused list opens no watch'); },
});

describe('waiting until what an apply made has rolled out', () => {
  it('watches each namespace\'s workloads on the cluster it was handed, says what it waits for as it changes, and ends once everything rolled out', async () => {
    const cluster = scriptedRollout([[items(...starting('monitoring'), ...running('traefik')), items(...running('monitoring'), ...running('traefik'))]]);
    const steps = on(cluster);
    const told: string[] = [];
    await untilRolledOut(steps, { what: 'the monitoring of desk', reach: DESK, namespaces: ['monitoring', 'traefik'], log: (line) => told.push(line) });
    expect(steps.reached).toEqual([DESK]);
    expect(new Set(cluster.listed.map((path) => path.split('/namespaces/')[1]?.split('/')[0]))).toEqual(new Set(['monitoring', 'traefik']));
    expect(told).toEqual(['the monitoring of desk waits: deployment/exporter has 0 of 1 available']);
  });

  it('ends at once on namespaces that hold nothing', async () => {
    const cluster = scriptedRollout([[items()]]);
    const told: string[] = [];
    await untilRolledOut(on(cluster), { what: 'SearXNG', reach: DESK, namespaces: ['searxng'], log: (line) => told.push(line) });
    expect(cluster.listed).toHaveLength(6);
    expect(told).toEqual([]);
  });

  it('fails, saying why, once something it made can never run', async () => {
    const steps = on(scriptedRollout([[items(...starting('monitoring')), items(...pulling('monitoring'))]]));
    const failed = await untilRolledOut(steps, { what: 'the monitoring of desk', reach: DESK, namespaces: ['monitoring'] }).then(() => undefined, (err: unknown) => err);
    expect(failed).toBeInstanceOf(CannotRollOut);
    expect((failed as CannotRollOut).message).toBe('the monitoring of desk cannot finish: exporter-1-a: ImagePullBackOff');
  });

  it('fails, saying why, when the cluster refuses to show what it made', async () => {
    const steps = on(refusing('deployments.apps is forbidden'));
    await expect(untilRolledOut(steps, { what: 'SearXNG', reach: DESK, namespaces: ['searxng'] }))
      .rejects.toThrow('SearXNG cannot finish: what it made could not be watched: Error from server (Forbidden): deployments.apps is forbidden');
  });

  it('waits on one workload alone when it names one, whatever another in its namespace does, beating on each change it hears', async () => {
    const steps = on(scriptedRollout([[items(...starting('webui'), other), items(...running('webui'), other)]]));
    const beats: unknown[] = [];
    await untilRolledOut(steps, { what: 'open-webui', reach: DESK, namespaces: ['webui'], workload: 'deployment/exporter', beat: (detail) => beats.push(detail) });
    expect(beats).toEqual(['deployment/exporter', 'deployment/exporter']);
  });
});

describe('a workload an activity waits on that can never become ready', () => {
  it('fails the activity for good, saying which workload and why, so Temporal does not try it again', async () => {
    const steps = on(scriptedRollout([[items(...pulling('webui'), other)]]));
    await expect(untilRolledOut(steps, { what: 'deployment/exporter', reach: DESK, namespaces: ['webui'], workload: 'deployment/exporter' }).catch(finalWhenCannotRollOut))
      .rejects.toMatchObject({ nonRetryable: true, type: 'CannotRollOut', message: 'deployment/exporter cannot become ready: exporter-1-a: ImagePullBackOff' });
  });

  it('passes any other failure on as it was', () => {
    const other = new Error('the cluster is gone');
    expect(() => finalWhenCannotRollOut(other)).toThrow(other);
  });
});

describe('applying a stack while watching what it makes', () => {
  it('ends when the apply ends, watching the namespaces it was handed meanwhile', async () => {
    let applied: () => void = () => undefined;
    const steps = on(scriptedRollout([[items(...starting('shop'))]]), () => new Promise((done) => { applied = () => done({ stdout: '', logFile: '' }); }));
    const ended = applyWatched(steps, 'shop', { env: {} }, { what: 'shop', reach: DESK, namespaces: ['shop'] });
    await Promise.resolve();
    applied();
    await ended;
    expect(steps.reached).toEqual([DESK]);
    expect(steps.infra.deploy).toHaveBeenCalledWith('shop', expect.objectContaining({ env: {} }));
  });

  it('stops the apply and fails, saying why, once something it made can never run', async () => {
    let signal: AbortSignal | undefined;
    const steps = on(scriptedRollout([[items(...starting('shop')), items(...pulling('shop'))]]), (_stack, options) => new Promise((_done, failed) => {
      signal = options?.signal;
      signal?.addEventListener('abort', () => failed(new Error('stopped')));
    }));
    const failed = await applyWatched(steps, 'shop', { env: {} }, { what: 'shop', reach: DESK, namespaces: ['shop'] }).then(() => undefined, (err: unknown) => err);
    expect(failed).toBeInstanceOf(CannotRollOut);
    expect((failed as CannotRollOut).message).toBe('shop cannot finish: exporter-1-a: ImagePullBackOff');
    expect(signal?.aborted).toBe(true);
  });

  it('fails with the apply\'s own failure', async () => {
    const steps = on(scriptedRollout([[items()]]), async () => { throw new Error('terraform said no'); });
    await expect(applyWatched(steps, 'shop', { env: {} }, { what: 'shop', reach: DESK, namespaces: ['shop'] })).rejects.toThrow('terraform said no');
  });

  it('says it cannot watch what the apply makes, and lets the apply finish', async () => {
    let applied: () => void = () => undefined;
    const steps = on(refusing('pods is forbidden'), () => new Promise((done) => { applied = () => done({ stdout: '', logFile: '' }); }));
    const told: string[] = [];
    const ended = applyWatched(steps, 'shop', { env: {} }, { what: 'shop', reach: DESK, namespaces: ['shop'], log: (line) => { told.push(line); applied(); } });
    await ended;
    expect(told).toEqual(['what shop made could not be watched while it applies: Error from server (Forbidden): pods is forbidden']);
  });
});
