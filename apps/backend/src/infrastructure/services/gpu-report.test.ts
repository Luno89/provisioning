import { describe, expect, it } from 'vitest';
import type { MachineGpu } from '@koala/engine-core';
import type { ClusterMetadata } from '../../platform/index.js';
import { MemoryInfrastructureStore } from '../testing/memory-store.js';
import { reportedGpus } from './gpu-report.js';

const R9700: MachineGpu = { vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
const desk = (extra: Partial<ClusterMetadata> = {}): ClusterMetadata => ({ id: 'machine-desk', name: 'desk', status: 'healthy', machineId: 'device-desk', ...extra });

describe('the GPUs a machine reported, as its setup reads them', () => {
  it('are what the machine last reported, with its name, once it has', async () => {
    const store = new MemoryInfrastructureStore();
    await store.saveCluster(desk({ gpus: [R9700] }));
    expect(await reportedGpus(store, 'machine-desk', new AbortController().signal)).toEqual({ name: 'desk', gpus: [R9700] });
  });

  it('are none on a machine that reported none', async () => {
    const store = new MemoryInfrastructureStore();
    await store.saveCluster(desk({ gpus: [] }));
    expect(await reportedGpus(store, 'machine-desk', new AbortController().signal)).toEqual({ name: 'desk', gpus: [] });
  });

  it('wait for the machine\'s first report when its setup starts before the machine has said, and come with it', async () => {
    const store = new MemoryInfrastructureStore();
    const waiting: string[] = [];
    const read = reportedGpus(store, 'machine-desk', new AbortController().signal, (line) => waiting.push(line));
    await store.saveCluster(desk());
    await store.saveCluster(desk({ name: 'other', id: 'machine-other', gpus: [] }));
    await store.patchCluster('machine-desk', { gpus: [R9700] });
    expect(await read).toEqual({ name: 'desk', gpus: [R9700] });
    expect(waiting).toEqual(['waiting for machine-desk to report its GPUs']);
  });

  it('stop waiting with the reason when the setup is stopped', async () => {
    const store = new MemoryInfrastructureStore();
    const stop = new AbortController();
    const read = reportedGpus(store, 'machine-desk', stop.signal);
    stop.abort(new Error('the run was stopped'));
    await expect(read).rejects.toThrow('the run was stopped');
  });
});
