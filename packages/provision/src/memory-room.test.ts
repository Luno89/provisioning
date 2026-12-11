import { describe, expect, it } from 'vitest';
import { memoryBytes, sideBySideNeeds, unclaimedMemory } from './memory-room.js';

const Mi = 1024 * 1024;
const Gi = 1024 * Mi;

const container = (memory?: string) => ({ name: 'c', ...(memory ? { resources: { requests: { memory } } } : {}) });
const pod = (namespace: string, name: string, containers: object[], phase = 'Running', initContainers: object[] = []) => ({ metadata: { namespace, name }, spec: { containers, initContainers }, status: { phase } });
const used = (namespace: string, name: string, ...memory: string[]) => ({ metadata: { namespace, name }, containers: memory.map((each) => ({ usage: { memory: each } })) });
const deployment = (name: string, rolling: boolean, ...containers: object[]) => ({ kind: 'Deployment', metadata: { name }, spec: { strategy: rolling ? { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } } : { type: 'Recreate' }, template: { spec: { containers } } } });
const job = (name: string, ...containers: object[]) => ({ kind: 'Job', metadata: { name }, spec: { template: { spec: { containers } } } });

describe('how much memory a machine has unclaimed', () => {
  it('reads the sizes Kubernetes writes', () => {
    expect(memoryBytes('512Mi')).toBe(512 * Mi);
    expect(memoryBytes('2Gi')).toBe(2 * Gi);
    expect(memoryBytes('12243968Ki')).toBe(12243968 * 1024);
    expect(memoryBytes('1G')).toBe(1e9);
    expect(memoryBytes('500M')).toBe(5e8);
    expect(memoryBytes('1048576')).toBe(Mi);
    expect(memoryBytes('512000m')).toBe(512);
    expect(memoryBytes('1E+6')).toBe(1e6);
    expect(() => memoryBytes('lots')).toThrow('"lots" is not a size of memory Kubernetes writes');
  });

  it('is what the node gives pods less, for each pod still placed, the more of what it asked for and what it uses, so a pod that asked for nothing still counts what it holds', () => {
    const nodes = [{ status: { allocatable: { memory: '10Gi' } } }];
    const pods = [
      pod('nowrinkles', 'backend', [container('448Mi'), container('32Mi')]),
      pod('monitoring', 'prometheus', [container()]),
      pod('nowrinkles', 'seed', [container('256Mi')], 'Succeeded'),
    ];
    const usage = [used('nowrinkles', 'backend', '300Mi', '10Mi'), used('monitoring', 'prometheus', '474Mi')];
    expect(unclaimedMemory(nodes, pods, usage)).toBe(10 * Gi - 480 * Mi - 474 * Mi);
  });

  it('counts a pod no measure names yet by what it asked for', () => {
    expect(unclaimedMemory([{ status: { allocatable: { memory: '4Gi' } } }], [pod('a', 'new', [container('1Gi')], 'Pending')], [])).toBe(3 * Gi);
  });
});

describe('what an upgrade needs on top of what runs, to start the new beside the old', () => {
  it('is each process it starts beside its old one and each setup Job it runs, and nothing for what it replaces in place', () => {
    const manifest = [
      deployment('backend', true, container('448Mi'), container('32Mi')),
      deployment('worker-cluster', true, container('1Gi')),
      deployment('temporal', false, container('256Mi')),
      job('seed', container('256Mi')),
      { kind: 'Service', metadata: { name: 'backend' } },
    ];
    expect(sideBySideNeeds(manifest)).toBe(480 * Mi + Gi + 256 * Mi);
  });

  it('counts percentage maxSurge deployments instead of treating "25%" as zero', () => {
    const percentage = { kind: 'Deployment', metadata: { name: 'api' }, spec: { strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%' } }, template: { spec: { containers: [container('512Mi')] } } } };
    const zeroPct = { kind: 'Deployment', metadata: { name: 'zero' }, spec: { strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '0%' } }, template: { spec: { containers: [container('512Mi')] } } } };
    expect(sideBySideNeeds([percentage, zeroPct])).toBe(512 * Mi);
  });
});
