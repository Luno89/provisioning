import path from 'node:path';
import { ignore } from '@koala/engine-core/failures';
import { amdDiscreteCards, amdDrmDevice, groupedGpus, gpusWithoutDriver, gpuVendorsOnBus,LSPCI_QUERY, NVIDIA_SMI_QUERY, nvidiaCards, type GpuCard, type GpuReport, type GpuVendor, type GpuWithoutDriver, type KfdNode } from '@koala/engine-core';

export interface GpuProbe {
  platform: NodeJS.Platform;
  run(file: string, args: string[]): Promise<string>;
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  list(dir: string): Promise<string[]>;
}

export const KFD_NODES = '/sys/class/kfd/kfd/topology/nodes';

export const NVIDIA_CDI_HOOK = '/usr/bin/nvidia-cdi-hook';
export const NVIDIA_RUNTIME = '/usr/bin/nvidia-container-runtime';

interface Read {
  cards: GpuCard[];
  problems: string[];
}

type Pci = { lspci: string } | { problem: string };

async function nvidiaOf(probe: GpuProbe, pci: Pci | undefined): Promise<Read> {
  try {
    return { cards: nvidiaCards(await probe.run('nvidia-smi', NVIDIA_SMI_QUERY)), problems: [] };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { cards: [], problems: [] };
    if (pci && 'lspci' in pci &&!gpuVendorsOnBus(pci.lspci).includes('nvidia')) return { cards: [], problems: [] };
    return { cards: [], problems: [`nvidia-smi is installed but does not answer, so the NVIDIA driver needs fixing: ${(err as Error).message.split('\n')[0]}`] };
  }
}

async function amdOf(probe: GpuProbe, pci: Pci | undefined): Promise<Read> {
  if (!await probe.exists(KFD_NODES)) return { cards: [], problems: [] };
  let nodes: string[];
  try {
    nodes = await probe.list(KFD_NODES);
  } catch (err) {
    return { cards: [], problems: [`the AMD kernel driver is loaded but its GPU list cannot be read: ${(err as Error).message}`] };
  }
  const read = await Promise.all(nodes.map((node) => kfdNode(probe, node)));
  const found = amdDiscreteCards(read.flatMap((node) => ('problem' in node ? [] : [node])), pci && 'lspci' in pci ? pci.lspci : undefined);
  return { cards: found.cards, problems: [...read.flatMap((node) => ('problem' in node ? [node.problem] : [])), ...found.problems] };
}

async function kfdNode(probe: GpuProbe, node: string): Promise<KfdNode | { problem: string }> {
  const dir = path.join(KFD_NODES, node);
  let properties: string;
  let banks: string[];
  try {
    properties = await probe.read(path.join(dir, 'properties'));
    const names = await probe.list(path.join(dir, 'mem_banks'));
    banks = await Promise.all(names.map((bank) => probe.read(path.join(dir, 'mem_banks', bank, 'properties'))));
  } catch (err) {
    return { problem: `the AMD kernel driver lists node ${node} but it cannot be read: ${(err as Error).message}` };
  }
  const drm = amdDrmDevice(properties);
  const device = drm ? await probe.list(drm).catch(ignore('amdDiscreteCards names a GPU whose DRM device cannot be listed as one Koala cannot tell apart')) : undefined;
  const ids = drm && device ? await pciIdsOf(probe, drm) : undefined;
  const metrics = drm && device && !device.includes('board_info') && device.includes('gpu_metrics')
    ? await probe.read(path.join(drm, 'gpu_metrics')).catch(ignore('amdDiscreteCards names a GPU with no board_info and no gpu_metrics it can read as one Koala cannot tell is integrated'))
    : undefined;
  return { properties, banks, ...(device ? { device } : {}), ...(ids ? { ids } : {}), ...(metrics !== undefined ? { metrics } : {}) };
}

const pciIdsOf = (probe: GpuProbe, drm: string): Promise<{ device: string; revision: string } | undefined> =>
  Promise.all([probe.read(path.join(drm, 'device')), probe.read(path.join(drm, 'revision'))])
    .then(([device, revision]) => ({ device, revision }))
    .catch(ignore('amdDiscreteCards names a card whose PCI ids cannot be read as one whose resource Koala cannot say'));

const CANNOT_TELL = 'so Koala cannot tell whether a GPU here is missing its driver';

export async function driverlessOf(probe: Pick<GpuProbe, 'platform' | 'run'>): Promise<{ withoutDriver: GpuWithoutDriver[] } | { problem: string }> {
  if (probe.platform !== 'linux') return { withoutDriver: [] };
  return driverlessFrom(await pciOf(probe));
}

export async function vendorsOnBus(probe: Pick<GpuProbe, 'platform' | 'run'>): Promise<{ vendors: string[] } | { problem: string }> {
  if (probe.platform !== 'linux') return { vendors: [] };
  const pci = await pciOf(probe);
  return 'lspci' in pci ? { vendors: gpuVendorsOnBus(pci.lspci) } : pci;
}

async function pciOf(probe: Pick<GpuProbe, 'run'>): Promise<Pci> {
  try {
    return { lspci: await probe.run('lspci', LSPCI_QUERY) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { problem: `lspci is not installed here, ${CANNOT_TELL}` };
    return { problem: `lspci does not answer, ${CANNOT_TELL}: ${(err as Error).message.split('\n')[0]}` };
  }
}

const driverlessFrom = (pci: Pci): { withoutDriver: GpuWithoutDriver[] } | { problem: string } =>
  'lspci' in pci ? { withoutDriver: gpusWithoutDriver(pci.lspci) } : pci;

export async function machineGpus(probe: GpuProbe): Promise<GpuReport> {
  const pci = probe.platform === 'linux' ? await pciOf(probe) : undefined;
  const reads = [await nvidiaOf(probe, pci), await amdOf(probe, pci)];
  const driverless = pci ? driverlessFrom(pci) : { withoutDriver: [] };
  const problems = [...reads.flatMap((read) => read.problems), ...('problem' in driverless ? [driverless.problem] : [])];
  const withoutDriver = 'withoutDriver' in driverless ? driverless.withoutDriver : [];
  const cards = reads.flatMap((read) => read.cards);
  if (!cards.length) return { gpus: [], problems, withoutDriver };
  const [hook, runtime] = await Promise.all([probe.exists(NVIDIA_CDI_HOOK), probe.exists(NVIDIA_RUNTIME)]);
  const cdi = cards.some((card) => card.vendor === 'nvidia') && hook && runtime;
  const usable = (vendor: GpuVendor): boolean => vendor === 'amd' || cdi;
  return { gpus: groupedGpus(cards, usable), problems, withoutDriver };
}
