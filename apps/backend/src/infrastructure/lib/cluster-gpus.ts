import { GPU_VENDOR_LABELS, GPU_VENDORS, gpuCountOf, type GpuVendor, type MachineGpu } from '@koala/engine-core';
import type { ClusterMetadata } from '../../platform/index.js';
import type { Rollout } from '@koala/provision';

export interface GpuPlugin {
  manifest: string;
  daemonSet: string;
  namespace: string;
  selector: string;
  label: string;
}

export const GPU_PLUGINS: Record<GpuVendor, GpuPlugin> = {
  nvidia: { manifest: 'k8s/gpu-device-plugin/nvidia.yaml', daemonSet: 'nvidia-device-plugin-daemonset', namespace: 'kube-system', selector: 'name=nvidia-device-plugin-ds', label: GPU_VENDOR_LABELS.nvidia },
  amd: { manifest: 'k8s/gpu-device-plugin/amd.yaml', daemonSet: 'amdgpu-device-plugin-daemonset', namespace: 'kube-system', selector: 'name=amdgpu-dp-ds', label: GPU_VENDOR_LABELS.amd },
};

const GPU_APPS: Record<string, { countField: string; vendorField?: string; vendor?: GpuVendor; label: string }> = {
  vllm: { countField: 'vllmGpuCount', vendorField: 'vllmGpuVendor', label: 'vLLM' },
  tabbyapi: { countField: 'tabbyGpuCount', vendor: 'nvidia', label: 'TabbyAPI' },
  radiance: { countField: 'radianceGpuCount', vendor: 'amd', label: 'Radiance' },
};

const PICKED_BY = { immich: 'immichGpu' } as const;
const picks = (appType: string): appType is keyof typeof PICKED_BY => appType in PICKED_BY;
const PICK_PROBLEM = 'Say where Immich runs its photo recognition: none for the CPU, or nvidia or amd for one of the machine\'s GPUs.';

export function gpuVendorsOf(appType: string): GpuVendor[] {
  if (picks(appType)) return [...GPU_VENDORS];
  const app = GPU_APPS[appType];
  if (!app) return [];
  return app.vendor ? [app.vendor] : [...GPU_VENDORS];
}

const gpuFieldsOf = (appType: string): string[] => {
  if (picks(appType)) return [PICKED_BY[appType]];
  const app = GPU_APPS[appType];
  return app ? [app.countField, ...(app.vendorField ? [app.vendorField] : [])] : [];
};

export function gpusRequestedOf(appType: string, request: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(gpuFieldsOf(appType).filter((field) => request[field] !== undefined).map((field) => [field, request[field]]));
}

export interface GpuAsk {
  count: number;
  vendor?: GpuVendor | undefined;
  appType?: string | undefined;
}

export function gpuAskOf(appType: string, config: Record<string, unknown>): GpuAsk | { problem: string } | undefined {
  if (picks(appType)) {
    const pick = config[PICKED_BY[appType]];
    if (pick === undefined || pick === 'none') return undefined;
    const vendor = GPU_VENDORS.find((one) => one === pick);
    return vendor ? { count: 1, vendor, appType } : { problem: PICK_PROBLEM };
  }
  const app = GPU_APPS[appType];
  if (!app) return undefined;
  const raw = config[app.countField];
  const count = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
  if (!Number.isInteger(count) || count < 1) return { problem: `Say how many GPUs ${app.label} uses: 1 or more. Koala runs no model on CPU.` };
  const named = app.vendorField ? config[app.vendorField] : undefined;
  const vendor = app.vendor ?? (GPU_VENDORS.includes(named as GpuVendor) ? named as GpuVendor : undefined);
  return vendor ? { count, vendor, appType } : { count, appType };
}

const insteadOf = (appType: string | undefined, gpus: Parameters<typeof gpuCountOf>[0]): string | undefined => {
  if (!appType || picks(appType)) return undefined;
  const sentences = Object.entries(GPU_APPS).filter(([type]) => type !== appType).flatMap(([type, app]) => {
    const on = gpuVendorsOf(type).filter((vendor) => gpuCountOf(gpus, vendor) > 0);
    if (!on.length) return [];
    const usable = on.reduce((sum, vendor) => sum + gpuCountOf(gpus, vendor), 0);
    return [`${app.label} runs on its ${on.map((vendor) => GPU_PLUGINS[vendor].label).join(' and ')} GPU${usable === 1 ? '' : 's'}: deploy it instead`];
  });
  return sentences.length ? sentences.join('; ') : undefined;
};

export const GPU_CDI_HINT = 'Run the command from My Machines again on it, which offers to install it (the NVIDIA Container Toolkit).';

const plural = (count: number, label?: string) => `${count} ${label ? `${label} ` : ''}GPU${count === 1 ? '' : 's'}`;

export type GpuDecision = { vendor: GpuVendor; resource: string } | { refused: string };

const listed = (items: string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`);

export function gpuDeployRefusal(cluster: Pick<ClusterMetadata, 'name' | 'machineId' | 'gpus' | 'gpuProblems' | 'gpusWithoutDriver'>, ask: GpuAsk): GpuDecision {
  const asked = plural(ask.count, ask.vendor ? GPU_PLUGINS[ask.vendor].label : undefined);
  const withoutDriver = (vendor: GpuVendor | undefined): string | undefined => {
    const bare = (cluster.gpusWithoutDriver ?? []).filter((gpu) => !vendor || gpu.vendor === vendor);
    return bare.length ? `${bare.map((gpu) => `${gpu.count} × ${GPU_PLUGINS[gpu.vendor].label} ${gpu.device}`).join(', ')} whose driver is not installed` : undefined;
  };
  if (!cluster.machineId) return { refused: `This app asks for ${asked}, and only a machine's own cluster runs apps on GPUs; ${cluster.name} is not one. Pick one of your machines that has them.` };
  if (!cluster.gpus) return { refused: `This app asks for ${asked}, and ${cluster.name} has not said which GPUs it has: its agent is from before GPUs were reported, or it has not connected since. Once it connects with a current agent, it says.` };
  if (cluster.gpus.length === 0) {
    const bare = withoutDriver(ask.vendor);
    if (bare) return { refused: `This app asks for ${asked}, and ${cluster.name} has ${bare}.` };
    const why = cluster.gpuProblems?.length ? cluster.gpuProblems.join('; ') : 'no NVIDIA or AMD GPU answers there, so apps there cannot be given one';
    return { refused: `This app asks for ${asked}, and ${cluster.name} shows none: ${why}.` };
  }
  const present = GPU_VENDORS.filter((vendor) => gpuCountOf(cluster.gpus, vendor, false) > 0);
  if (!ask.vendor && present.length > 1) return { refused: `This app asks for ${asked}, and ${cluster.name} has ${present.map((vendor) => GPU_PLUGINS[vendor].label).join(' and ')} GPUs: say which to use.` };
  const vendor = ask.vendor ?? present[0]!;
  const label = GPU_PLUGINS[vendor].label;
  const there = gpuCountOf(cluster.gpus, vendor, false);
  if (there === 0) {
    const bare = withoutDriver(vendor);
    if (bare) return { refused: `This app asks for ${asked}, and ${cluster.name} has ${bare}.` };
    const others = cluster.gpus.map((gpu) => `${gpu.count} × ${gpu.model}`).join(', ');
    const instead = insteadOf(ask.appType, cluster.gpus);
    if (instead) return { refused: `This app asks for ${asked}, and ${cluster.name} has no ${label} GPU (it has ${others}). ${instead}, or pick another machine that has an ${label} GPU.` };
    return { refused: `This app asks for ${asked}, and ${cluster.name} has no ${label} GPU (it has ${others}). Pick another machine that has one.` };
  }
  const usable = gpuCountOf(cluster.gpus, vendor);
  const askedOf = plural(ask.count, label);
  if (usable === 0) return { refused: `This app asks for ${askedOf}. ${cluster.name} has ${plural(there, label)}, and pods there cannot be given them yet: NVIDIA's CDI support is not installed. ${GPU_CDI_HINT}` };
  if (ask.count > usable) {
    const bare = withoutDriver(vendor);
    return { refused: `This app asks for ${askedOf}, and ${cluster.name} has ${plural(usable, label)}${bare ? `, and ${bare}` : ''}. Ask for ${usable} or fewer.` };
  }
  const cards = cluster.gpus.filter((gpu) => gpu.vendor === vendor && gpu.runtime);
  if (cards.some((gpu) => !gpu.resource)) return { refused: `This app asks for ${askedOf}, and ${cluster.name}'s agent is from before a machine said which resource its GPUs are offered to pods under. It updates itself while the machine is idle; deploy again once it has.` };
  const products = new Map<string, number>();
  for (const gpu of cards) products.set(gpu.resource!, (products.get(gpu.resource!) ?? 0) + gpu.count);
  const [resource, most] = [...products].reduce((best, next) => (next[1] > best[1] ? next : best));
  if (ask.count > most) {
    return { refused: `This app asks for ${askedOf}, and ${cluster.name}'s ${label} GPUs are of different products, ${listed(cards.map((gpu) => `${gpu.count} × ${gpu.model}`))}, and one app is given cards of one product. Ask for ${most} or fewer.` };
  }
  return { vendor, resource };
}

export function gpuChangeRefusal(existing: Record<string, unknown>, patch: Record<string, unknown>, cluster: Pick<ClusterMetadata, 'name' | 'machineId' | 'gpus' | 'gpuProblems' | 'gpusWithoutDriver'> | undefined): GpuDecision | 'none' | undefined {
  const appType = String(existing.appType ?? '');
  if (existing.gpuResource && !gpuFieldsOf(appType).some((field) => field in patch)) return undefined;
  const ask = gpuAskOf(appType, { ...existing, ...patch });
  if (!ask) return picks(appType) && existing.gpuResource ? 'none' : undefined;
  if ('problem' in ask) return { refused: ask.problem };
  if (!cluster) return { refused: 'This app asks for GPUs, and its cluster is not known here.' };
  return gpuDeployRefusal(cluster, ask);
}

export function advertisedGpus(nodes: unknown, resource: string): number {
  const items = (nodes as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return 0;
  let total = 0;
  for (const node of items) {
    const value = Number((node as { status?: { allocatable?: Record<string, unknown> } } | undefined)?.status?.allocatable?.[resource] ?? 0);
    if (Number.isFinite(value) && value > 0) total += value;
  }
  return total;
}

export type GpuPluginState = { state: 'ready' } | { state: 'waiting'; reason: string } | { state: 'failed'; reason: string };

const DRIVER_ADVICE: Record<GpuVendor, { missing: RegExp; advice: (again: string) => string }> = {
  nvidia: { missing: /no runtime for "nvidia"|\/dev\/nvidia|NVML|libnvidia/, advice: (again) => `Run the command from My Machines again on it, which offers to install NVIDIA's CDI support (the NVIDIA Container Toolkit), restart k3s there once it is installed, then ${again}.` },
  amd: { missing: /\/dev\/kfd|\/dev\/dri|\/sys\/class\/kfd/, advice: () => 'Restart k3s on it once the AMD kernel driver is loaded.' },
};

const PULL_REASONS = new Set(['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName']);
const GO_PANIC = /^panic: /m;
const INOTIFY = /fsnotify|inotify/i;
const LOG_SHOWN = 'the end of its log before it last ended:';

const registryOf = (image: string): string => {
  const first = image.split('/')[0]!;
  return image.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost') ? first : 'docker.io';
};

function unpulledImage(pods: readonly unknown[]): string | undefined {
  for (const pod of pods as { status?: { containerStatuses?: { image?: string; state?: { waiting?: { reason?: string } } }[] } }[]) {
    const stuck = (pod?.status?.containerStatuses ?? []).find((container) => PULL_REASONS.has(container.state?.waiting?.reason ?? '') && container.image);
    if (stuck) return stuck.image;
  }
  return undefined;
}

export interface GpuPlace {
  machine: string;
  again: string;
}

export interface GpuWant {
  vendor: GpuVendor;
  resource: string;
  count: number;
}

export function gpuWantsOf(gpus: readonly MachineGpu[]): GpuWant[] {
  const wants: GpuWant[] = [];
  for (const gpu of gpus) {
    if (!gpu.runtime || !gpu.resource) continue;
    const same = wants.find((want) => want.vendor === gpu.vendor && want.resource === gpu.resource);
    if (same) same.count += gpu.count;
    else wants.push({ vendor: gpu.vendor, resource: gpu.resource, count: gpu.count });
  }
  return wants;
}

export function gpuPluginAdvice(vendor: GpuVendor, at: GpuPlace, told: string, why: string, pods: readonly unknown[]): string {
  const { machine, again } = at;
  const label = GPU_PLUGINS[vendor].label;
  const image = unpulledImage(pods);
  if (image) return `Koala could not pull the plugin's pinned image ${image} from ${registryOf(image)}: check that ${machine} reaches ${registryOf(image)}, then ${again}.`;
  const log = why.includes(LOG_SHOWN) ? why.slice(why.indexOf(LOG_SHOWN)) : '';
  if (GO_PANIC.test(log)) {
    const inotify = INOTIFY.test(log) ? ` The panic names inotify: ${machine} may have used up its inotify instances; raise fs.inotify.max_user_instances there (sysctl), then ${again}.` : '';
    return `The ${label} device plugin itself crashed: its log, below, ends in a Go panic, a fault of the plugin and not of the driver.${inotify}`;
  }
  if (DRIVER_ADVICE[vendor].missing.test(`${told}\n${why}`)) return DRIVER_ADVICE[vendor].advice(again);
  if (log) return `The ${label} device plugin itself crashed: the end of its log, below, says why.`;
  return why ? 'What Koala could read of it is below.' : '';
}

export function gpuPluginState(want: GpuWant, advertised: number, plugin: Rollout, at: GpuPlace, why = '', pods: readonly unknown[] = []): GpuPluginState {
  const { machine } = at;
  const label = GPU_PLUGINS[want.vendor].label;
  const under = why ? `\n${why}` : '';
  if (plugin.state === 'hopeless') {
    const advice = gpuPluginAdvice(want.vendor, at, plugin.reason, why, pods);
    return { state: 'failed', reason: `the ${label} device plugin cannot run on ${machine}: ${plugin.reason}.${advice ? ` ${advice}` : ''}${under}` };
  }
  if (plugin.state === 'rolling') return { state: 'waiting', reason: `the ${label} device plugin is not running its new spec yet: ${plugin.waiting}${under}` };
  if (advertised >= want.count) return { state: 'ready' };
  return { state: 'waiting', reason: `the node advertises ${advertised} of the ${plural(want.count, label)} asked for so far, as ${want.resource}` };
}

export function runtimeRefused(events: unknown): string | undefined {
  const items = (events as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return undefined;
  for (const event of items) {
    const { reason, message } = (event ?? {}) as { reason?: unknown; message?: unknown };
    if (reason === 'FailedCreatePodSandBox' && typeof message === 'string' && /no runtime for/i.test(message)) return message;
  }
  return undefined;
}
