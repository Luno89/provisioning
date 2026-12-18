import { GPU_VENDOR_LABELS, usableVendors, type GpuVendor, type MachineGpu } from '@koala/engine-core/machine-gpus';
import type { WizardData } from '../../apps/frontend/src/features/infrastructure/lib/wizard-defaults';

export const SHARED_MODEL_NAME = 'shared-model';

const PROVISIONED_BY = 'test:model-live';

const TABBY_SHARED = {
  app: 'TabbyAPI',
  appType: 'tabbyapi',
  model: 'turboderp/Qwen3.5-9B-exl3',
  revision: '4.00bpw',
  gpus: 1,
  gpuVendor: 'nvidia',
  provisionedBy: PROVISIONED_BY,
} as const;

const RADIANCE_SHARED = {
  app: 'Radiance',
  appType: 'radiance',
  model: 'StillDeadcode/minicpm5-2b-iq8r',
  file: 'minicpm5-2b-iq8r.rad',
  gpus: 1,
  gpuVendor: 'amd',
  provisionedBy: PROVISIONED_BY,
} as const;

export type SharedModel = typeof TABBY_SHARED | typeof RADIANCE_SHARED;

export const SHARED_MODELS: { [Vendor in GpuVendor]: Extract<SharedModel, { gpuVendor: Vendor }> } = { nvidia: TABBY_SHARED, amd: RADIANCE_SHARED };

const RUNS_ON = 'the shared model runs on an NVIDIA GPU (TabbyAPI) or an AMD GPU (Radiance)';

export function sharedModelOf(gpus: readonly MachineGpu[] | undefined): SharedModel | { why: string } {
  if (!gpus) return { why: 'the machine has not reported its GPUs, so which model server runs on them is not known: its agent is from before GPUs were reported, or it has not connected since' };
  if (gpus.length === 0) return { why: `the machine reports no GPU, and ${RUNS_ON}` };
  const vendors = usableVendors(gpus);
  const [first] = vendors;
  if (!first) return { why: `the machine reports no GPU a pod can be given (${gpus.map((gpu) => `${gpu.count} × ${gpu.model}, not usable yet`).join('; ')}), and ${RUNS_ON}` };
  if (vendors.length === 1) return SHARED_MODELS[first];
  const usable = gpus.filter((gpu) => gpu.runtime && gpu.count > 0);
  const unmeasured = usable.find((gpu) => !(gpu.memoryMiB > 0));
  if (unmeasured) return { why: `the machine reports usable ${vendors.map((vendor) => GPU_VENDOR_LABELS[vendor]).join(' and ')} GPUs, and the shared model runs on the vendor whose GPUs have the most memory, but its ${unmeasured.model} reports none` };
  const memoryOf = (vendor: GpuVendor): number => usable.filter((gpu) => gpu.vendor === vendor).reduce((sum, gpu) => sum + gpu.memoryMiB * gpu.count, 0);
  const most = vendors.reduce((best, next) => (memoryOf(next) > memoryOf(best) ? next : best));
  return SHARED_MODELS[most];
}

export function sharedModelWizard(shared: SharedModel): Partial<WizardData> {
  if (shared.appType === 'tabbyapi') return { appType: shared.appType, tabbyModel: shared.model, tabbyRevision: shared.revision, tabbyGpuCount: String(shared.gpus) };
  return { appType: shared.appType, radianceModel: shared.model, radianceFile: shared.file, radianceGpuCount: String(shared.gpus) };
}

export interface SharedModelListing { id: string; name: string; status: string }

export type SharedModelState = { ready: true; id: string } | { ready: false; why: string };

export function sharedModelState(shared: SharedModel, deployments: readonly SharedModelListing[], defaultModelId: string | null): SharedModelState {
  const provision = `npm run ${shared.provisionedBy} provisions it`;
  const found = deployments.find((deployment) => deployment.name === SHARED_MODEL_NAME);
  if (!found) return { ready: false, why: `this Koala has no ${SHARED_MODEL_NAME} (${shared.app} serving ${shared.model}): ${provision}` };
  if (found.status !== 'running') return { ready: false, why: `${SHARED_MODEL_NAME} is ${found.status}, not running: ${provision}` };
  if (defaultModelId !== found.id) return { ready: false, why: `${SHARED_MODEL_NAME} runs but the default model is ${defaultModelId ?? 'none'}: ${provision}` };
  return { ready: true, id: found.id };
}
