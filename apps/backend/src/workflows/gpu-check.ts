import type { GpuVendor } from '@koala/engine-core';
import type { AppSettings } from '../platform/index.js';

export interface GpuCheckAsked {
  appType: string;
  vllmGpuCount?: number | undefined;
  vllmGpuVendor?: GpuVendor | undefined;
  tabbyGpuCount?: number | undefined;
  radianceGpuCount?: number | undefined;
  immichGpu?: AppSettings['immichGpu'] | undefined;
}

export interface GpuCheck {
  vendor: GpuVendor | undefined;
  count: number | undefined;
  startsWithout?: true;
}

export function gpusToCheck(args: GpuCheckAsked): GpuCheck | undefined {
  if (args.appType === 'immich') return args.immichGpu && args.immichGpu !== 'none' ? { vendor: args.immichGpu, count: 1, startsWithout: true } : undefined;
  const asked: GpuCheck | undefined = args.appType === 'tabbyapi' ? { vendor: 'nvidia', count: args.tabbyGpuCount }
    : args.appType === 'radiance' ? { vendor: 'amd', count: args.radianceGpuCount }
      : args.appType === 'vllm' ? { vendor: args.vllmGpuVendor, count: args.vllmGpuCount }
        : undefined;
  return asked && asked.count !== 0 ? asked : undefined;
}
