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

function on(cluster: ClusterWatch, deploy?: InfrastructureService['deploy'], logs: (args: readonly string[]) => Promise<string> = async () => '') {
  const access = mock<ClusterAccess>();
  const reached: unknown[] = [];
  const logsRead: string[][] = [];
  access.chartCluster.mockImplementation((target) => {
    reached.push(target);
    return { ...cluster, helm: async () => '', kubectl: async (args) => (args[0] === 'logs' ? (logsRead.push([...args]), logs(args)) : cluster.kubectl(args)) };
  });
  const infra = mock<InfrastructureService>();
  infra.deploy.mockImplementation(deploy ?? (async () => ({ stdout: '', logFile: '' })));
  return { access, infra, reached, logsRead };
}

const warning = (namespace: string, reason: string, message: string) => ({ kind: 'Event', metadata: { name: `exporter-1-a.${reason}`, namespace }, type: 'Warning', reason, message, involvedObject: { kind: 'Pod', name: 'exporter-1-a' }, lastTimestamp: '2026-12-14T10:00:00Z' });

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
    expect(told).toEqual(['the monitoring of desk waits: deployment/exporter has 0 of 1 available\nexporter-1-a waits in ContainerCreating']);
  });

  it('says under what it waits for why each pod is not available yet: its container\'s state, how it last ended and its newest warnings', async () => {
    const crashing = pod('shop', { ready: false, restartCount: 1, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 10s restarting failed container=c' } }, lastState: { terminated: { exitCode: 128, reason: 'StartError', message: 'exec: "odoo": executable file not found in $PATH' } } });
    const cluster = scriptedRollout([[items(exporter('shop', 0), set('shop'), crashing, warning('shop', 'FailedMount', 'secret "shop-db" not found')), items(...running('shop'))]]);
    const told: string[] = [];
    await untilRolledOut(on(cluster), { what: 'shop', reach: DESK, namespaces: ['shop'], log: (line) => told.push(line) });
    expect(told[0]).toBe([
      'shop waits: deployment/exporter has 0 of 1 available; exporter-1-a crashed 1 of 3 tries',
      'exporter-1-a waits in CrashLoopBackOff: back-off 10s restarting failed container=c; it last ended with exit code 128 (StartError): exec: "odoo": executable file not found in $PATH',
      'exporter-1-a was warned: FailedMount: secret "shop-db" not found',
    ].join('\n'));
  });

  it('ends at once on namespaces that hold nothing, watching their workloads and their pods\' events', async () => {
    const cluster = scriptedRollout([[items()]]);
    const told: string[] = [];
    await untilRolledOut(on(cluster), { what: 'SearXNG', reach: DESK, namespaces: ['searxng'], log: (line) => told.push(line) });
    expect(cluster.listed).toHaveLength(7);
    expect(cluster.listed).toContain('/api/v1/namespaces/searxng/events?fieldSelector=involvedObject.kind%3DPod');
    expect(told).toEqual([]);
  });

  it('fails with the end of the log a container wrote before it last ended, once it has crashed on three tries', async () => {
    const crashed = (restarts: number) => pod('shop', { ready: false, restartCount: restarts, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 1, reason: 'Error', finishedAt: '2026-12-14T10:00:00Z' } } });
    const cluster = scriptedRollout([[items(exporter('shop', 0), set('shop'), crashed(1)), items(exporter('shop', 0), set('shop'), crashed(3))]]);
    const steps = on(cluster, undefined, async () => 'Error: could not connect to the database');
    const failed = await untilRolledOut(steps, { what: 'shop', reach: DESK, namespaces: ['shop'] }).then(() => undefined, (err: unknown) => err);
    expect((failed as CannotRollOut).message).toBe([
      'shop cannot finish: exporter-1-a: CrashLoopBackOff, on 3 tries',
      'exporter-1-a last ended with exit code 1 (Error)',
      'the end of its log before it last ended:',
      'Error: could not connect to the database',
    ].join('\n'));
    expect(steps.logsRead).toContainEqual(['logs', 'exporter-1-a', '-n', 'shop', '-c', 'c', '--previous', '--tail', '20']);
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

  it('lets the apply finish though a part the app runs without can never run', async () => {
    const labels = { 'koala.app/runs-without': 'photo-recognition' };
    const part = pulling('shop').map((item) => ({ ...item, metadata: { ...item.metadata, labels } }));
    let applied: () => void = () => undefined;
    let stopped = false;
    const cluster = scriptedRollout([[items(...part)]]);
    const steps = on(cluster, (_stack, options) => new Promise((done) => {
      options?.signal?.addEventListener('abort', () => { stopped = true; done({ stdout: '', logFile: '' }); });
      applied = () => done({ stdout: '', logFile: '' });
    }));
    const ended = applyWatched(steps, 'shop', { env: {} }, { what: 'shop', reach: DESK, namespaces: ['shop'] });
    await new Promise((done) => { setImmediate(done); });
    applied();
    await ended;
    expect(stopped).toBe(false);
  });

  it('fails with the warning that says why what it made can never run, under the reason', async () => {
    const pullFailed = warning('shop', 'Failed', 'Failed to pull image "registry.invalid/shop:1": dial tcp: lookup registry.invalid: no such host');
    const steps = on(scriptedRollout([[items(...starting('shop'), pullFailed), items(...pulling('shop'), pullFailed)]]), (_stack, options) => new Promise((_done, failed) => {
      options?.signal?.addEventListener('abort', () => failed(new Error('stopped')));
    }));
    const failed = await applyWatched(steps, 'shop', { env: {} }, { what: 'shop', reach: DESK, namespaces: ['shop'] }).then(() => undefined, (err: unknown) => err);
    expect((failed as CannotRollOut).message).toBe('shop cannot finish: exporter-1-a: ImagePullBackOff\nexporter-1-a was warned: Failed: Failed to pull image "registry.invalid/shop:1": dial tcp: lookup registry.invalid: no such host');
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
