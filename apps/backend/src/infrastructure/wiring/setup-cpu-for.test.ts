import { describe, expect, it } from 'vitest';
import { setupCpuFor } from './provisioning.js';

describe('the share of the machine a Koala\'s own setup gets', () => {
  it('counts only the apps running or unhealthy on the Koala\'s own cluster, and measures that cluster', async () => {
    const measured: string[] = [];
    const patched: string[] = [];
    const cpu = setupCpuFor({
      access: {
        kubectl: async (_target, args) => {
          if (args[0] === 'get') return JSON.stringify({ items: [{ metadata: { name: 'worker' }, spec: { nodeName: 'desk' } }] });
          if (args[0] === 'patch') patched.push(args.at(-1)!);
          return '';
        },
        own: () => ({ clusterId: 'desk', kind: 'machine', kubeconfig: '' }),
      },
      namespace: 'luno',
      deployments: { getDeployments: async () => [
        { clusterId: 'desk', status: 'running' }, { clusterId: 'desk', status: 'unhealthy' }, { clusterId: 'desk', status: 'failed' },
        { clusterId: 'desk', status: 'deploying' }, { clusterId: 'rack', status: 'running' },
      ] },
      freeCpu: async (clusterId) => { measured.push(clusterId); return { freeCores: 1, measuredSeconds: 3600 }; },
    })('desk');
    expect(await cpu.cap()).toMatchObject({ capped: true, cores: 1 });
    expect(measured).toEqual(['desk']);
    expect(patched).toHaveLength(1);
  });

  it('uses the whole machine while only another machine runs the person\'s apps', async () => {
    const cpu = setupCpuFor({
      access: { kubectl: async () => { throw new Error('nothing is asked of the cluster'); }, own: () => ({ clusterId: 'desk', kind: 'machine', kubeconfig: '' }) },
      namespace: 'luno',
      deployments: { getDeployments: async () => [{ clusterId: 'rack', status: 'running' }] },
      freeCpu: async () => { throw new Error('nothing is measured'); },
    })('desk');
    expect(await cpu.cap()).toEqual({ capped: false, why: 'nothing of yours runs on this machine, so setup uses all of it' });
  });
});
