import type { GpuVendor } from '@koala/engine-core';
import type { ImmichMlDevice } from 'cdktf-infra/immich-images';

export interface GpuCheckAsked {
  appType: string;
  vllmGpuCount?: number | undefined;
  vllmGpuVendor?: GpuVendor | undefined;
  tabbyGpuCount?: number | undefined;
  radianceGpuCount?: number | undefined;
  immichMlDevice?: ImmichMlDevice | undefined;
}

export interface GpuCheck {
  vendor: GpuVendor | undefined;
  count: number | undefined;
}

const IMMICH_VENDOR: Record<Exclude<ImmichMlDevice, 'cpu'>, GpuVendor> = { cuda: 'nvidia', rocm: 'amd' };

export function gpusToCheck(args: GpuCheckAsked): GpuCheck | undefined {
  if (args.appType === 'immich') return args.immichMlDevice && args.immichMlDevice !== 'cpu' ? { vendor: IMMICH_VENDOR[args.immichMlDevice], count: 1 } : undefined;
  const asked: GpuCheck | undefined = args.appType === 'tabbyapi' ? { vendor: 'nvidia', count: args.tabbyGpuCount }
    : args.appType === 'radiance' ? { vendor: 'amd', count: args.radianceGpuCount }
      : args.appType === 'vllm' ? { vendor: args.vllmGpuVendor, count: args.vllmGpuCount }
        : undefined;
  return asked && asked.count !== 0 ? asked : undefined;
}
