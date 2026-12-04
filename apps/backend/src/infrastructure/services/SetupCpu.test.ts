import { describe, expect, it } from 'vitest';
import { SetupCpu } from './SetupCpu.js';

const pod = (name: string, extra: Record<string, unknown> = {}) => ({ metadata: { name, ...extra }, spec: { nodeName: 'desk' } });

function cluster(pods: unknown[], allocatable = '4') {
  const asked: string[][] = [];
  const access = {
    kubectl: async (_target: unknown, args: readonly string[]) => {
      asked.push([...args]);
      if (args[0] === 'get' && args[1] === 'pods') return JSON.stringify({ items: pods });
      if (args[0] === 'get' && args[1] === 'node') return JSON.stringify({ status: { allocatable: { cpu: allocatable } } });
      return '';
    },
  };
  const limits = () => asked.filter((args) => args[0] === 'patch').map((args) => (JSON.parse(args.at(-1)!) as { spec: { containers: { resources: { limits: { cpu: string } } }[] } }).spec.containers[0]!.resources.limits.cpu);
  const waited = () => asked.filter((args) => args[0] === 'wait').map((args) => args[1]);
  return { access, asked, limits, waited };
}

const at = (namespace: string, access: ReturnType<typeof cluster>['access'], appsRunning: number, free = { measuredSeconds: 3600, freeCores: 1.5 }) =>
  new SetupCpu({ access, target: { clusterId: 'desk', kind: 'machine', kubeconfig: '' }, namespace, appsRunning: async () => appsRunning, freeCpu: async () => free });

describe('the cluster worker\'s share of the machine while a Koala sets itself up', () => {
  it('caps every running cluster worker at the free cores and waits until each one runs with it', async () => {
    const world = cluster([pod('worker-a'), pod('worker-old', { deletionTimestamp: '2026-12-04T10:00:00Z' })]);
    expect(await at('luno', world.access, 2).cap()).toMatchObject({ capped: true, cores: 1.5 });
    expect(world.limits()).toEqual(['1500m']);
    expect(world.waited()).toEqual(['pod/worker-a']);
  });

  it('touches nothing and asks Prometheus nothing while no app runs', async () => {
    const world = cluster([pod('worker-a')]);
    const cpu = new SetupCpu({ access: world.access, target: { clusterId: 'desk', kind: 'machine', kubeconfig: '' }, namespace: 'luno', appsRunning: async () => 0, freeCpu: async () => { throw new Error('Prometheus is not there yet'); } });
    expect(await cpu.cap()).toMatchObject({ capped: false });
    expect(world.asked).toEqual([]);
  });

  it('gives each worker back all the cores its node has', async () => {
    const world = cluster([pod('worker-a')], '8');
    await at('luno', world.access, 2).lift();
    expect(world.limits()).toEqual(['8']);
  });

  it('refuses when no cluster worker runs where it looks', async () => {
    const world = cluster([]);
    await expect(at('luno', world.access, 2).cap()).rejects.toThrow('no cluster worker runs in luno');
  });
});
