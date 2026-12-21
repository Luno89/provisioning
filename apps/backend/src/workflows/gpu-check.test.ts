import { describe, expect, it } from 'vitest';
import { gpusToCheck } from './gpu-check.js';

describe('which GPUs a deploy waits to see advertised before it applies the app', () => {
  it('checks the model servers\' GPUs, the count and vendor they were deployed with', () => {
    expect(gpusToCheck({ appType: 'vllm', vllmGpuCount: 2, vllmGpuVendor: 'amd' })).toEqual({ vendor: 'amd', count: 2 });
    expect(gpusToCheck({ appType: 'tabbyapi', tabbyGpuCount: 1 })).toEqual({ vendor: 'nvidia', count: 1 });
    expect(gpusToCheck({ appType: 'radiance', radianceGpuCount: 1 })).toEqual({ vendor: 'amd', count: 1 });
  });

  it('checks the one GPU Immich\'s machine learning was given, NVIDIA\'s for CUDA and AMD\'s for ROCm', () => {
    expect(gpusToCheck({ appType: 'immich', immichMlDevice: 'cuda' })).toEqual({ vendor: 'nvidia', count: 1 });
    expect(gpusToCheck({ appType: 'immich', immichMlDevice: 'rocm' })).toEqual({ vendor: 'amd', count: 1 });
  });

  it('checks none for Immich on the CPU, an app that uses no GPU, or a model server told 0', () => {
    expect(gpusToCheck({ appType: 'immich', immichMlDevice: 'cpu' })).toBeUndefined();
    expect(gpusToCheck({ appType: 'wordpress' })).toBeUndefined();
    expect(gpusToCheck({ appType: 'vllm', vllmGpuCount: 0 })).toBeUndefined();
  });
});
