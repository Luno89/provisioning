import { describe, expect, it } from 'vitest';
import type { MachineGpu } from '@koala/engine-core/machine-gpus';
import { gpuVendorsOf } from '../../apps/backend/src/infrastructure/lib/cluster-gpus.js';
import { EMPTY_WIZARD_DATA } from '../../apps/frontend/src/features/infrastructure/lib/wizard-defaults';
import { deployPayloadOf } from '../../apps/frontend/src/features/infrastructure/lib/deploy-payload';
import { SHARED_MODEL_NAME, SHARED_MODELS, sharedModelOf, sharedModelState, sharedModelWizard, type SharedModel } from './shared-model.js';

const up = { id: 'd-1', name: SHARED_MODEL_NAME, status: 'running' };
const gpu = (vendor: MachineGpu['vendor'], count: number, runtime = true): MachineGpu => ({ vendor, model: vendor === 'amd' ? 'AMD Radeon AI PRO R9700' : 'RTX 3090', memoryMiB: 24576, count, runtime });
const chosen = (gpus: MachineGpu[] | undefined): SharedModel => {
  const found = sharedModelOf(gpus);
  if ('why' in found) throw new Error(found.why);
  return found;
};

describe('the shared model the live suites that need a model run on', () => {
  it('is TabbyAPI serving Qwen3.5 9B\'s 4.00bpw EXL3 on NVIDIA, and Radiance serving MiniCPM5 2B\'s .rad file on AMD, each on one GPU, provisioned by the model suite', () => {
    expect(SHARED_MODELS.nvidia).toEqual({ app: 'TabbyAPI', appType: 'tabbyapi', model: 'turboderp/Qwen3.5-9B-exl3', revision: '4.00bpw', gpus: 1, gpuVendor: 'nvidia', provisionedBy: 'test:model-live' });
    expect(SHARED_MODELS.amd).toEqual({ app: 'Radiance', appType: 'radiance', model: 'StillDeadcode/minicpm5-2b-iq8r', file: 'minicpm5-2b-iq8r.rad', gpus: 1, gpuVendor: 'amd', provisionedBy: 'test:model-live' });
  });

  it('asks each server for the GPUs of the vendor it runs on', () => {
    for (const shared of Object.values(SHARED_MODELS)) expect(gpuVendorsOf(shared.appType)).toEqual([shared.gpuVendor]);
  });

  it('is chosen from the GPUs the machine reports a pod can be given', () => {
    expect(chosen([gpu('nvidia', 1)])).toBe(SHARED_MODELS.nvidia);
    expect(chosen([gpu('amd', 2)])).toBe(SHARED_MODELS.amd);
    expect(chosen([gpu('nvidia', 1, false), gpu('amd', 2)])).toBe(SHARED_MODELS.amd);
  });

  it('is the server of the vendor whose usable GPUs have the most memory in all, when the machine reports GPUs of both vendors', () => {
    expect(chosen([gpu('nvidia', 1), gpu('amd', 2)])).toBe(SHARED_MODELS.amd);
    expect(chosen([{ ...gpu('nvidia', 1), memoryMiB: 81920 }, gpu('amd', 2)])).toBe(SHARED_MODELS.nvidia);
    expect(chosen([gpu('nvidia', 1), gpu('amd', 2, false), gpu('amd', 1)])).toBe(SHARED_MODELS.nvidia);
  });

  it('is TabbyAPI on NVIDIA when both vendors\' usable GPUs have the same memory in all', () => {
    expect(chosen([gpu('amd', 1), gpu('nvidia', 1)])).toBe(SHARED_MODELS.nvidia);
  });

  it('is none when both vendors\' GPUs are usable and one reports no memory, so their memory cannot be compared', () => {
    expect(sharedModelOf([gpu('nvidia', 1), { ...gpu('amd', 2), memoryMiB: 0 }])).toEqual({ why: 'the machine reports usable NVIDIA and AMD GPUs, and the shared model runs on the vendor whose GPUs have the most memory, but its AMD Radeon AI PRO R9700 reports none' });
  });

  it('is none on a machine that has not reported its GPUs, or reports none a pod can be given, saying which', () => {
    expect(sharedModelOf(undefined)).toEqual({ why: 'the machine has not reported its GPUs, so which model server runs on them is not known: its agent is from before GPUs were reported, or it has not connected since' });
    expect(sharedModelOf([])).toEqual({ why: 'the machine reports no GPU, and the shared model runs on an NVIDIA GPU (TabbyAPI) or an AMD GPU (Radiance)' });
    expect(sharedModelOf([gpu('nvidia', 1, false)])).toEqual({ why: 'the machine reports no GPU a pod can be given (1 × RTX 3090, not usable yet), and the shared model runs on an NVIDIA GPU (TabbyAPI) or an AMD GPU (Radiance)' });
  });

  it('is deployed with the fields the wizard sends for its server', () => {
    const payload = (shared: SharedModel) => deployPayloadOf({ ...EMPTY_WIZARD_DATA, strategy: 'native', name: SHARED_MODEL_NAME, clusterId: 'machine-m1', ...sharedModelWizard(shared) });
    expect(payload(SHARED_MODELS.nvidia)).toMatchObject({ appType: 'tabbyapi', name: SHARED_MODEL_NAME, clusterId: 'machine-m1', tabbyModel: 'turboderp/Qwen3.5-9B-exl3', tabbyRevision: '4.00bpw', tabbyGpuCount: 1 });
    expect(payload(SHARED_MODELS.amd)).toMatchObject({ appType: 'radiance', name: SHARED_MODEL_NAME, clusterId: 'machine-m1', radianceModel: 'StillDeadcode/minicpm5-2b-iq8r', radianceFile: 'minicpm5-2b-iq8r.rad', radianceGpuCount: 1 });
  });

  it('is ready when its deployment runs and is the Koala\'s default model', () => {
    expect(sharedModelState(SHARED_MODELS.amd, [up, { id: 'd-2', name: 'other', status: 'running' }], 'd-1')).toEqual({ ready: true, id: 'd-1' });
  });

  it('says why it is not ready, and which suite provisions it', () => {
    const provision = 'npm run test:model-live provisions it';
    expect(sharedModelState(SHARED_MODELS.amd, [], null)).toEqual({ ready: false, why: `this Koala has no ${SHARED_MODEL_NAME} (Radiance serving StillDeadcode/minicpm5-2b-iq8r): ${provision}` });
    expect(sharedModelState(SHARED_MODELS.nvidia, [], null)).toEqual({ ready: false, why: `this Koala has no ${SHARED_MODEL_NAME} (TabbyAPI serving turboderp/Qwen3.5-9B-exl3): ${provision}` });
    expect(sharedModelState(SHARED_MODELS.amd, [{ ...up, status: 'failed' }], 'd-1')).toEqual({ ready: false, why: `${SHARED_MODEL_NAME} is failed, not running: ${provision}` });
    expect(sharedModelState(SHARED_MODELS.amd, [up], 'd-9')).toEqual({ ready: false, why: `${SHARED_MODEL_NAME} runs but the default model is d-9: ${provision}` });
  });
});
