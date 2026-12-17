import { describe, expect, it } from 'vitest';
import type { ChartCluster, Watch } from '@koala/provision';
import { KOALA_SETUP_COMPONENTS } from '../lib/koala-rollout.js';
import { koalaRolloutWaitFor, setupCpuFor } from './provisioning.js';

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

describe('waiting for Koala\'s own rollout before setting up a revision', () => {
  it('watches Koala\'s own cluster in its namespace until old pods are gone, logging what it waits on', async () => {
    const rev2Deployments = KOALA_SETUP_COMPONENTS.map((component) => ({
      kind: 'Deployment',
      metadata: { name: `instance-${component}`, uid: `dep-${component}`, generation: 2, annotations: { 'deployment.kubernetes.io/revision': '2' } },
      spec: { replicas: 1, selector: { matchLabels: { 'app.kubernetes.io/component': component } } },
      status: { observedGeneration: 2, replicas: 1, updatedReplicas: 1, availableReplicas: 1 },
    }));
    const rev2ReplicaSets = KOALA_SETUP_COMPONENTS.map((component) => ({
      kind: 'ReplicaSet',
      metadata: { name: `${component}-rev2`, uid: `rs-${component}`, annotations: { 'deployment.kubernetes.io/revision': '2' }, ownerReferences: [{ kind: 'Deployment', name: `instance-${component}` }] },
    }));
    const rev2Pods = KOALA_SETUP_COMPONENTS.map((component) => ({
      kind: 'Pod',
      metadata: { name: `${component}-rev2-pod`, uid: `pod-${component}`, labels: { 'app.kubernetes.io/component': component }, ownerReferences: [{ kind: 'ReplicaSet', name: `${component}-rev2` }] },
      status: { phase: 'Running' },
    }));
    const oldBackendPod = {
      kind: 'Pod',
      metadata: { name: 'backend-rev1-pod', uid: 'pod-old-backend', labels: { 'app.kubernetes.io/component': 'backend' }, ownerReferences: [{ kind: 'ReplicaSet', name: 'backend-rev1' }] },
      status: { phase: 'Running' },
    };

    let podWatch!: (chunk: string) => void;
    let opened!: () => void;
    const podsWatched = new Promise<void>((done) => { opened = done; });
    const chartCluster: ChartCluster = {
      helm: async () => '',
      kubectl: async (args) => {
        const raw = args.find((arg) => arg.startsWith('--raw=')) ?? '';
        if (raw.includes('/deployments')) return JSON.stringify({ metadata: { resourceVersion: '1' }, items: rev2Deployments });
        if (raw.includes('/replicasets')) return JSON.stringify({ metadata: { resourceVersion: '1' }, items: rev2ReplicaSets });
        return JSON.stringify({ metadata: { resourceVersion: '1' }, items: [...rev2Pods, oldBackendPod] });
      },
      watch: async (path, heard): Promise<Watch> => {
        if (path.includes('/pods')) {
          podWatch = heard;
          opened();
        }
        return { stop: () => undefined, ended: new Promise(() => undefined) };
      },
    };
    const logged: string[] = [];
    const wait = koalaRolloutWaitFor({
      access: { chartCluster: () => chartCluster, own: () => ({ clusterId: 'desk', kind: 'koala' }) },
      namespace: 'nowrinkles',
      log: (line) => { logged.push(line); },
    })(new AbortController().signal);
    await podsWatched;
    podWatch(`${JSON.stringify({ type: 'DELETED', object: oldBackendPod })}\n`);
    await wait;
    expect(logged).toEqual(['[provisioning] waiting to start setup: deployment/instance-backend still has old pod backend-rev1-pod stopping']);
  });
});
