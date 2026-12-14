import { describe, expect, it } from 'vitest';
import { podsWhy, previousLogs, withWhy } from './pod-why.js';

const deployment = (name: string) => ({ kind: 'Deployment', metadata: { name, namespace: 'shop', generation: 1, annotations: { 'deployment.kubernetes.io/revision': '1' } }, spec: { replicas: 1 }, status: { observedGeneration: 1 } });
const set = (name: string) => ({ kind: 'ReplicaSet', metadata: { name: `${name}-1`, namespace: 'shop', annotations: { 'deployment.kubernetes.io/revision': '1' }, ownerReferences: [{ kind: 'Deployment', name }] } });
const pod = (owner: string, container: Record<string, unknown>) => ({ kind: 'Pod', metadata: { name: `${owner}-1-a`, namespace: 'shop', ownerReferences: [{ kind: 'ReplicaSet', name: `${owner}-1` }] }, status: { phase: 'Running', containerStatuses: [{ name: 'app', ready: false, ...container }] } });
const crashed = (owner: string, restarts: number) => pod(owner, { restartCount: restarts, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 2, reason: 'Error' } } });
const warning = (about: string, message: string) => ({ kind: 'Event', metadata: { name: `${about}.1`, namespace: 'shop' }, type: 'Warning', reason: 'BackOff', message, involvedObject: { kind: 'Pod', name: about }, lastTimestamp: '2026-12-14T10:00:00Z' });

describe('why the pods of what Koala waits on are not available', () => {
  it('says it of every pod listed, reading the log each crashed container wrote before it last ended', async () => {
    const asked: string[][] = [];
    const logOf = previousLogs({ kubectl: async (args) => { asked.push([...args]); return 'panic: boom'; } });
    const items = [deployment('shop'), set('shop'), crashed('shop', 1), warning('shop-1-a', 'Back-off restarting failed container'), deployment('cron'), set('cron'), pod('cron', { state: { waiting: { reason: 'ContainerCreating' } } })];
    expect(await podsWhy(items, '', logOf)).toBe([
      'shop-1-a waits in CrashLoopBackOff; it last ended with exit code 2 (Error)',
      'the end of its log before it last ended:',
      'panic: boom',
      'shop-1-a was warned: BackOff: Back-off restarting failed container',
      'cron-1-a waits in ContainerCreating',
    ].join('\n'));
    expect(asked).toEqual([['logs', 'shop-1-a', '-n', 'shop', '-c', 'app', '--previous', '--tail', '20']]);
  });

  it('says it only of the pods of the one workload it waits on when it names one', () => {
    const items = [deployment('shop'), set('shop'), pod('shop', { state: { waiting: { reason: 'ContainerCreating' } } }), deployment('cron'), set('cron'), crashed('cron', 3)];
    expect(podsWhy(items, '', async () => 'never asked', 'deployment/shop')).toBe('shop-1-a waits in ContainerCreating');
  });

  it('answers at once, reading nothing, when no container needs its log read', () => {
    expect(podsWhy([], '', async () => 'never asked')).toBe('');
  });

  it('puts the reasons under the line they explain, and nothing under a line that has none', () => {
    expect(withWhy('shop waits', 'shop-1-a waits in ContainerCreating')).toBe('shop waits\nshop-1-a waits in ContainerCreating');
    expect(withWhy('shop waits', '')).toBe('shop waits');
  });
});

describe('the log a container wrote before it last ended', () => {
  it('is read once for each time it ended, however often its pod changes in between', async () => {
    const asked: string[][] = [];
    const logOf = previousLogs({ kubectl: async (args) => { asked.push([...args]); return `try ${asked.length}`; } });
    const previous = { pod: 'plugin-x', namespace: 'kube-system', container: 'plugin' };
    expect(await logOf({ ...previous, restarts: 1 })).toBe('\nthe end of its log before it last ended:\ntry 1');
    expect(await logOf({ ...previous, restarts: 1 })).toBe('\nthe end of its log before it last ended:\ntry 1');
    expect(await logOf({ ...previous, restarts: 2 })).toBe('\nthe end of its log before it last ended:\ntry 2');
    expect(asked).toEqual([1, 2].map(() => ['logs', 'plugin-x', '-n', 'kube-system', '-c', 'plugin', '--previous', '--tail', '20']));
  });

  it('says why it could not be read rather than leave it out', async () => {
    const logOf = previousLogs({ kubectl: async () => { throw new Error('unable to retrieve container logs for containerd://4f2a'); } });
    expect(await logOf({ pod: 'p', namespace: 'shop', container: 'app', restarts: 1 })).toBe('\nits log before it last ended could not be read: unable to retrieve container logs for containerd://4f2a');
  });
});
