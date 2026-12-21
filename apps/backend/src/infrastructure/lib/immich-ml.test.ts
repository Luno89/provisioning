import { describe, expect, it } from 'vitest';
import type { MachineGpu } from '@koala/engine-core';
import type { ClusterMetadata } from '../../platform/index.js';
import { immichMlOf } from './immich-ml.js';

const RTX: MachineGpu = { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true };
const R9700: MachineGpu = { vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 2, runtime: true };
const cluster = (over: Partial<ClusterMetadata>): ClusterMetadata => ({ id: 'c1', name: 'desk', status: 'healthy', ...over });
const desk = (over: Partial<ClusterMetadata>): ClusterMetadata => cluster({ machineId: 'm1', gpus: [], gpuProblems: [], ...over });

describe('which of Immich\'s machine-learning images runs, decided from the machine\'s own report', () => {
  it('runs the CUDA image on one of the machine\'s NVIDIA GPUs, asked for under the resource the machine offers them as, and says so', () => {
    expect(immichMlOf(desk({ gpus: [RTX] }))).toEqual({
      device: 'cuda',
      resource: 'nvidia.com/gpu',
      says: 'Smart search and face recognition run on one of desk\'s NVIDIA GeForce RTX 3090 GPUs, through Immich\'s CUDA image.',
    });
  });

  it('runs the ROCm image on one AMD card, asked for under that card\'s own product resource, and says so', () => {
    expect(immichMlOf(desk({ gpus: [R9700] }))).toEqual({
      device: 'rocm',
      resource: 'amd.com/gpu-ai-pro-r9700',
      says: 'Smart search and face recognition run on one of desk\'s AMD Radeon AI PRO R9700 GPUs, through Immich\'s ROCm image.',
    });
  });

  it('takes an NVIDIA GPU over an AMD one when the machine has both, CUDA being the backend Immich calls most reliable', () => {
    expect(immichMlOf(desk({ gpus: [R9700, RTX] }))).toMatchObject({ device: 'cuda', resource: 'nvidia.com/gpu' });
  });

  it('runs the CPU image on a machine with no GPU, and says why', () => {
    expect(immichMlOf(desk({ gpus: [] }))).toEqual({
      device: 'cpu',
      says: 'Smart search and face recognition run on the CPU, through Immich\'s CPU image: desk reports no NVIDIA or AMD GPU.',
    });
  });

  it('names the GPU whose driver is missing and what the machine said went wrong, rather than only that there is none', () => {
    expect(immichMlOf(desk({ gpus: [], gpusWithoutDriver: [{ vendor: 'amd', device: 'Navi 48', count: 1 }] })).says)
      .toBe('Smart search and face recognition run on the CPU, through Immich\'s CPU image: desk has 1 × AMD Navi 48 whose driver is not installed.');
    expect(immichMlOf(desk({ gpus: [], gpuProblems: ['nvidia-smi does not answer'] })).says)
      .toBe('Smart search and face recognition run on the CPU, through Immich\'s CPU image: desk reports no NVIDIA or AMD GPU: nvidia-smi does not answer.');
  });

  it('never asks for an NVIDIA GPU pods cannot be given, saying what would let it use one', () => {
    const ml = immichMlOf(desk({ gpus: [{ ...RTX, runtime: false }] }));
    expect(ml).toMatchObject({ device: 'cpu' });
    expect(ml).not.toHaveProperty('resource');
    expect(ml.says).toBe('Smart search and face recognition run on the CPU, through Immich\'s CPU image: desk has 2 NVIDIA GPUs, and pods there cannot be given them yet: NVIDIA\'s CDI support is not installed. Run the command from My Machines again on it, which offers to install it (the NVIDIA Container Toolkit), then deploy Immich again.');
  });

  it('runs the CPU image on a machine that has not reported its GPUs, saying so rather than guessing', () => {
    expect(immichMlOf(cluster({ machineId: 'm1' })).says)
      .toBe('Smart search and face recognition run on the CPU, through Immich\'s CPU image: desk has not said which GPUs it has yet. Once it has, deploy Immich again and it uses one if it can.');
  });

  it('runs the CPU image on a cluster that is not one of the person\'s machines, which never gives apps a GPU', () => {
    expect(immichMlOf(cluster({ gpus: [RTX] })).says)
      .toBe('Smart search and face recognition run on the CPU, through Immich\'s CPU image: only a machine\'s own cluster gives apps a GPU, and desk is not one.');
  });
});
