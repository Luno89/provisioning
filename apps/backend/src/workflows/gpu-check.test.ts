import { describe, expect, it } from 'vitest';
import { gpusToCheck } from './gpu-check.js';

describe('which GPUs a deploy waits to see advertised before it applies the app', () => {
  it('checks the model servers\' GPUs, the count and vendor they were deployed with', () => {
    expect(gpusToCheck({ appType: 'vllm', vllmGpuCount: 2, vllmGpuVendor: 'amd' })).toEqual({ vendor: 'amd', count: 2 });
    expect(gpusToCheck({ appType: 'tabbyapi', tabbyGpuCount: 1 })).toEqual({ vendor: 'nvidia', count: 1 });
    expect(gpusToCheck({ appType: 'radiance', radianceGpuCount: 1 })).toEqual({ vendor: 'amd', count: 1 });
  });

  it('checks the one GPU picked for Immich as one it can start without, so its photos never wait on it', () => {
    expect(gpusToCheck({ appType: 'immich', immichGpu: 'nvidia' })).toEqual({ vendor: 'nvidia', count: 1, startsWithout: true });
    expect(gpusToCheck({ appType: 'immich', immichGpu: 'amd' })).toEqual({ vendor: 'amd', count: 1, startsWithout: true });
  });

  it('checks none for Immich on the CPU, an app that uses no GPU, or a model server told 0', () => {
    expect(gpusToCheck({ appType: 'immich', immichGpu: 'none' })).toBeUndefined();
    expect(gpusToCheck({ appType: 'immich' })).toBeUndefined();
    expect(gpusToCheck({ appType: 'wordpress' })).toBeUndefined();
    expect(gpusToCheck({ appType: 'vllm', vllmGpuCount: 0 })).toBeUndefined();
  });
});
