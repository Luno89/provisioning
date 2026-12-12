export type GpuVendor = 'nvidia' | 'amd';

export const GPU_VENDORS: readonly GpuVendor[] = ['nvidia', 'amd'];

export const GPU_VENDOR_LABELS: Record<GpuVendor, string> = { nvidia: 'NVIDIA', amd: 'AMD' };

import { amdPluginResource } from './amd-products.js';

export { amdPluginResource, amdPluginResources } from './amd-products.js';

export interface GpuCard {
  vendor: GpuVendor;
  model: string;
  memoryMiB: number;
  resource: string;
}

export interface MachineGpu extends Omit<GpuCard, 'resource'> {
  resource?: string;
  count: number;
  runtime: boolean;
}

export interface KfdNode {
  properties: string;
  banks: readonly string[];
  device?: readonly string[];
  ids?: { device: string; revision: string };
  metrics?: string;
}

export const AMD_PCI_VENDOR = 4098;

export const NVIDIA_RESOURCE = 'nvidia.com/gpu';

export const NVIDIA_SMI_QUERY = ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'];

export function nvidiaCards(csv: string): GpuCard[] {
  const cards: GpuCard[] = [];
  for (const line of csv.split('\n')) {
    const at = line.lastIndexOf(',');
    if (at < 0) continue;
    const model = line.slice(0, at).trim();
    const memoryMiB = Number(line.slice(at + 1).trim());
    if (!model || !Number.isFinite(memoryMiB) || memoryMiB <= 0) continue;
    cards.push({ vendor: 'nvidia', model, memoryMiB: Math.round(memoryMiB), resource: NVIDIA_RESOURCE });
  }
  return cards;
}

const property = (properties: string, name: string): number | undefined => {
  const line = properties.split('\n').find((entry) => entry.trim().split(/\s+/)[0] === name);
  const value = line ? Number(line.trim().split(/\s+/)[1]) : NaN;
  return Number.isFinite(value) ? value : undefined;
};

export const gfxName = (target: number): string =>
  `gfx${Math.floor(target / 10000)}${Math.floor(target / 100) % 100}${(target % 100).toString(16)}`;

const amdGpuNode = (properties: string): boolean =>
  property(properties, 'vendor_id') === AMD_PCI_VENDOR && (property(properties, 'simd_count') ?? 0) > 0 && (property(properties, 'cpu_cores_count') ?? 0) === 0;

export function amdDrmDevice(properties: string): string | undefined {
  if (!amdGpuNode(properties)) return undefined;
  const minor = property(properties, 'drm_render_minor');
  return minor === undefined ? undefined : `/sys/class/drm/renderD${minor}/device`;
}

const FRAME_BUFFER_HEAPS = new Set([1, 2]);

const frameBufferBytes = (banks: readonly string[]): number =>
  banks.filter((bank) => FRAME_BUFFER_HEAPS.has(property(bank, 'heap_type') ?? -1)).reduce((sum, bank) => sum + (property(bank, 'size_in_bytes') ?? 0), 0);

const hex = (value: number, width: number): string => value.toString(16).padStart(width, '0');

const pciSlotOf = (properties: string): string | undefined => {
  const location = property(properties, 'location_id');
  if (location === undefined) return undefined;
  const domain = property(properties, 'domain') ?? 0;
  const slot = `${hex(location >> 8, 2)}:${hex((location >> 3) & 0x1f, 2)}.${location & 0x7}`;
  return domain ? `${hex(domain, 4)}:${slot}` : slot;
};

const marketingName = (device: string): string => /\[([^\]]+)\]$/.exec(device)?.[1] ?? device;

const lspciNameOf = (lspci: string | undefined, slot: string | undefined): string | undefined => {
  if (!lspci || !slot) return undefined;
  const gpu = pciGpus(lspci).find(({ fields }) => fields.get('Slot') === slot);
  const named = gpu ? pciName(gpu.fields.get('Device') ?? '') : '';
  return named && named !== 'Device' ? marketingName(named) : undefined;
};

const DISCRETE_METRICS = new Set([1]);
const INTEGRATED_METRICS = new Set([2, 3]);

const boardOf = (node: KfdNode): 'discrete' | 'integrated' | 'unstated' => {
  if (node.device?.includes('board_info')) return 'discrete';
  const format = node.metrics && node.metrics.length >= 4 ? node.metrics.charCodeAt(2) : undefined;
  if (format !== undefined && DISCRETE_METRICS.has(format)) return 'discrete';
  if (format !== undefined && INTEGRATED_METRICS.has(format)) return 'integrated';
  return 'unstated';
};

export function amdDiscreteCards(nodes: readonly KfdNode[], lspci: string | undefined): { cards: GpuCard[]; problems: string[] } {
  const cards: GpuCard[] = [];
  const problems: string[] = [];
  for (const node of nodes) {
    if (!amdGpuNode(node.properties)) continue;
    const target = property(node.properties, 'gfx_target_version');
    const name = target ? gfxName(target) : 'without a gfx target';
    if (!node.device) {
      problems.push(`the AMD GPU ${name} has no DRM device Koala can read at ${amdDrmDevice(node.properties) ?? 'any render minor'}, so Koala cannot tell whether it is a card of its own or the processor's integrated GPU`);
      continue;
    }
    const board = boardOf(node);
    if (board === 'integrated') continue;
    if (board === 'unstated') {
      problems.push(`Koala cannot tell whether the AMD GPU ${name} is integrated: its driver states neither a board of its own (board_info) nor a gpu_metrics table Koala can read, so it is not offered to apps`);
      continue;
    }
    const bytes = frameBufferBytes(node.banks);
    if (bytes <= 0) {
      problems.push(`the AMD GPU ${name} states no memory of its own, so Koala cannot say how much it has`);
      continue;
    }
    if (!node.ids?.device.trim() || !node.ids.revision.trim()) {
      problems.push(`the AMD GPU ${name} states no PCI device and revision Koala can read, so Koala cannot say which resource AMD's device plugin offers it to pods under`);
      continue;
    }
    const listed = lspciNameOf(lspci, pciSlotOf(node.properties));
    const model = listed ? `AMD ${listed}` : target ? `AMD ${name}` : 'AMD GPU';
    cards.push({ vendor: 'amd', model, memoryMiB: Math.round(bytes / 1024 / 1024), resource: amdPluginResource(node.ids.device, node.ids.revision) });
  }
  return { cards, problems };
}

export function groupedGpus(cards: readonly GpuCard[], runtime: (vendor: GpuVendor) => boolean): MachineGpu[] {
  const groups = new Map<string, MachineGpu>();
  for (const card of cards) {
    const key = `${card.vendor}\n${card.model}\n${card.memoryMiB}\n${card.resource}`;
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { ...card, count: 1, runtime: runtime(card.vendor) });
  }
  return [...groups.values()];
}

export const gpuCountOf = (gpus: readonly MachineGpu[] | undefined, vendor: GpuVendor, usableOnly = true): number =>
  (gpus ?? []).filter((gpu) => gpu.vendor === vendor && (!usableOnly || gpu.runtime)).reduce((sum, gpu) => sum + gpu.count, 0);

export const usableVendors = (gpus: readonly MachineGpu[] | undefined): GpuVendor[] =>
  GPU_VENDORS.filter((vendor) => gpuCountOf(gpus, vendor) > 0);

export interface GpuWithoutDriver {
  vendor: GpuVendor;
  device: string;
  count: number;
}

export const LSPCI_QUERY = ['-vmmnnk'];

const PCI_VENDORS: Record<string, { vendor: GpuVendor; driver: string }> = {
  '10de': { vendor: 'nvidia', driver: 'nvidia' },
  '1002': { vendor: 'amd', driver: 'amdgpu' },
};

const pciCode = (value: string): string | undefined => /\[([0-9a-f]{4})\]$/i.exec(value.trim())?.[1]?.toLowerCase();

const pciName = (value: string): string => value.trim().replace(/\s*\[[0-9a-f]{4}\]$/i, '').trim();

interface PciGpu {
  fields: Map<string, string>;
  vendorId: string;
  known: { vendor: GpuVendor; driver: string };
}

function pciGpus(lspci: string): PciGpu[] {
  const found: PciGpu[] = [];
  for (const record of lspci.split(/\n\s*\n/)) {
    const fields = new Map<string, string>();
    for (const line of record.split('\n')) {
      const at = line.indexOf(':');
      if (at > 0 && !fields.has(line.slice(0, at))) fields.set(line.slice(0, at), line.slice(at + 1).trim());
    }
    if (!pciCode(fields.get('Class') ?? '')?.startsWith('03')) continue;
    const vendorId = pciCode(fields.get('Vendor') ?? '');
    const known = vendorId ? PCI_VENDORS[vendorId] : undefined;
    if (vendorId && known) found.push({ fields, vendorId, known });
  }
  return found;
}

export const gpuVendorsOnBus = (lspci: string): GpuVendor[] => {
  const vendors = new Set(pciGpus(lspci).map((gpu) => gpu.known.vendor));
  return GPU_VENDORS.filter((vendor) => vendors.has(vendor));
};

export function gpusWithoutDriver(lspci: string): GpuWithoutDriver[] {
  const found: GpuWithoutDriver[] = [];
  for (const { fields, vendorId, known } of pciGpus(lspci)) {
    if (fields.get('Driver') === known.driver) continue;
    const named = pciName(fields.get('Device') ?? '');
    const device = named && named !== 'Device' ? named : `device ${vendorId}:${pciCode(fields.get('Device') ?? '') ?? 'unknown'}`;
    const same = found.find((entry) => entry.vendor === known.vendor && entry.device === device);
    if (same) same.count += 1;
    else found.push({ vendor: known.vendor, device, count: 1 });
  }
  return found;
}

export interface GpuReport {
  gpus: MachineGpu[];
  problems: string[];
  withoutDriver: GpuWithoutDriver[];
}

export interface MachineCapacity {
  cpuCores: number;
  memoryMiB: number;
}
