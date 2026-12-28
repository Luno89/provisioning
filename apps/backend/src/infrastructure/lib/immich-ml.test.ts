import { describe, expect, it } from 'vitest';
import type { MachineGpu } from '@koala/engine-core';
import type { ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { gpuAskOf, gpuDeployRefusal } from './cluster-gpus.js';
import { resolveImmichDefaults } from './immich-ml.js';

const RTX: MachineGpu = { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true };
const R9700: MachineGpu = { vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 2, runtime: true };
const cluster = (over: Partial<ClusterMetadata>): ClusterMetadata => ({ id: 'c1', name: 'desk', status: 'healthy', ...over });
const desk = (over: Partial<ClusterMetadata>): ClusterMetadata => cluster({ machineId: 'm1', gpus: [], gpuProblems: [], ...over });
const photos = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id: 'p', name: 'photos', clusterId: 'c1', strategy: 'native', status: 'running', appType: 'immich', ...over });

const picked = (pick: 'nvidia' | 'amd', on: ClusterMetadata) => {
  const ask = gpuAskOf('immich', { ...photos({ immichGpu: pick }) });
  if (!ask || 'problem' in ask) throw new Error('a GPU that was picked is asked for');
  return gpuDeployRefusal(on, ask);
};

describe('where Immich\'s photo recognition runs, which is the CPU unless the person picks a GPU', () => {
  it('is given one of the machine\'s NVIDIA GPUs when that was picked, under the resource the machine offers them as', () => {
    expect(picked('nvidia', desk({ gpus: [RTX] }))).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
  });

  it('is given one AMD card when that was picked, under that card\'s own product resource', () => {
    expect(picked('amd', desk({ gpus: [R9700] }))).toEqual({ vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700' });
  });

  it('is given the one the person picked when the machine has both, never the other', () => {
    expect(picked('amd', desk({ gpus: [R9700, RTX] }))).toMatchObject({ vendor: 'amd' });
    expect(picked('nvidia', desk({ gpus: [R9700, RTX] }))).toMatchObject({ vendor: 'nvidia' });
  });

  it('asks for no GPU when none was picked, whatever the machine has, and is recorded as the CPU', () => {
    expect(resolveImmichDefaults(photos()).immichGpu).toBe('none');
    expect(resolveImmichDefaults(photos({ immichGpu: 'amd' })).immichGpu).toBe('amd');
    expect(resolveImmichDefaults(photos({ appType: 'wordpress' }))).not.toHaveProperty('immichGpu');
    expect(gpuAskOf('immich', { ...photos({ immichGpu: 'none' }) })).toBeUndefined();
    expect(gpuAskOf('immich', { ...photos() })).toBeUndefined();
  });

  it('is refused a GPU whose driver is missing, or that the machine says went wrong, with that reason', () => {
    expect(picked('amd', desk({ gpus: [], gpusWithoutDriver: [{ vendor: 'amd', device: 'Navi 48', count: 1 }] })))
      .toEqual({ refused: 'This app asks for 1 AMD GPU, and desk has 1 × AMD Navi 48 whose driver is not installed.' });
    expect(picked('nvidia', desk({ gpus: [], gpuProblems: ['nvidia-smi does not answer'] })))
      .toEqual({ refused: 'This app asks for 1 NVIDIA GPU, and desk shows none: nvidia-smi does not answer.' });
  });

  it('is refused an NVIDIA GPU pods cannot be given, saying what would let it use one', () => {
    expect(picked('nvidia', desk({ gpus: [{ ...RTX, runtime: false }] })))
      .toEqual({ refused: 'This app asks for 1 NVIDIA GPU. desk has 2 NVIDIA GPUs, and pods there cannot be given them yet: NVIDIA\'s CDI support is not installed. Run the command from My Machines again on it, which offers to install it (the NVIDIA Container Toolkit).' });
  });

  it('is refused a GPU on a machine that has not reported its GPUs, saying so rather than guessing', () => {
    expect(picked('nvidia', cluster({ machineId: 'm1' })))
      .toEqual({ refused: 'This app asks for 1 NVIDIA GPU, and desk has not said which GPUs it has: its agent is from before GPUs were reported, or it has not connected since. Once it connects with a current agent, it says.' });
  });

  it('is refused a GPU on a cluster that is not one of the person\'s machines, which never gives apps a GPU', () => {
    expect(picked('nvidia', cluster({ gpus: [RTX] })))
      .toEqual({ refused: 'This app asks for 1 NVIDIA GPU, and only a machine\'s own cluster runs apps on GPUs; desk is not one. Pick one of your machines that has them.' });
  });
});
