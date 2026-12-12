import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AMDGPU_IDS, AMDGPU_IDS_SHA256 } from './amdgpu-ids.js';
import { amdDiscreteCards, amdDrmDevice, amdPluginResource, amdPluginResources, gfxName, gpuCountOf, gpusWithoutDriver, gpuVendorsOnBus, groupedGpus, nvidiaCards, usableVendors, type KfdNode } from './machine-gpus.js';
import { PLUGIN_SAYS, PLUGIN_SAYS_FOR_EVERY_PRODUCT_SHA256, R9700, R9700_WITH_RAPHAEL, R9700_WITH_RAPHAEL_LSPCI, RAPHAEL_CPU, RAPHAEL_IGPU } from '../testing/amd-sysfs.js';

const pci = (slot: string, klass: string, vendor: string, device: string, driver?: string): string =>
  [`Slot:\t${slot}`, `Class:\t${klass}`, `Vendor:\t${vendor}`, `Device:\t${device}`, 'Rev:\ta1', ...(driver ? [`Driver:\t${driver}`] : []), 'Module:\tnouveau', 'IOMMUGroup:\t13'].join('\n');

describe('the GPUs a machine has whose driver is not installed, from lspci', () => {
  it('names each NVIDIA or AMD card with no driver of its vendor\'s, counted by device, and leaves the ones whose driver is there', () => {
    const lspci = [
      pci('01:00.0', 'VGA compatible controller [0300]', 'NVIDIA Corporation [10de]', 'GA102 [GeForce RTX 3090] [2204]'),
      pci('06:00.0', 'VGA compatible controller [0300]', 'NVIDIA Corporation [10de]', 'GA102 [GeForce RTX 3090] [2204]', 'nouveau'),
      pci('07:00.0', '3D controller [0302]', 'NVIDIA Corporation [10de]', 'AD102 [GeForce RTX 4090] [2684]', 'nvidia'),
      pci('0c:00.0', 'VGA compatible controller [0300]', 'Advanced Micro Devices, Inc. [AMD/ATI] [1002]', 'Navi 31 [Radeon RX 7900 XT/7900 XTX] [744c]'),
      pci('79:00.0', 'VGA compatible controller [0300]', 'Advanced Micro Devices, Inc. [AMD/ATI] [1002]', 'Raphael [164e]', 'amdgpu'),
      pci('00:02.0', 'VGA compatible controller [0300]', 'Intel Corporation [8086]', 'Alder Lake-S GT1 [UHD Graphics 730] [4692]'),
      pci('02:00.0', 'Audio device [0403]', 'NVIDIA Corporation [10de]', 'GA102 High Definition Audio Controller [1aef]'),
    ].join('\n\n');
    expect(gpusWithoutDriver(`${lspci}\n`)).toEqual([
      { vendor: 'nvidia', device: 'GA102 [GeForce RTX 3090]', count: 2 },
      { vendor: 'amd', device: 'Navi 31 [Radeon RX 7900 XT/7900 XTX]', count: 1 },
    ]);
  });

  it('names a card lspci has no name for by its PCI ids', () => {
    expect(gpusWithoutDriver(pci('01:00.0', 'VGA compatible controller [0300]', 'NVIDIA Corporation [10de]', 'Device [2b85]'))).toEqual([{ vendor: 'nvidia', device: 'device 10de:2b85', count: 1 }]);
  });

  it('has none on a machine with no display controller', () => {
    expect(gpusWithoutDriver('')).toEqual([]);
  });
});

describe('the resource AMD\'s device plugin advertises a card under, named by product as the plugin does from the amdgpu.ids in its pinned image', () => {
  it('is the table the pins file names, byte for byte', () => {
    expect(createHash('sha256').update(AMDGPU_IDS).digest('hex')).toBe(AMDGPU_IDS_SHA256);
  });

  it('names each product as the plugin\'s own naming does, the plugin\'s own answers for its table included', () => {
    const resources = amdPluginResources(AMDGPU_IDS);
    expect(resources.size).toBe(744);
    expect(Object.fromEntries(PLUGIN_SAYS.map(([id]) => [id, resources.get(id)]))).toEqual(Object.fromEntries(PLUGIN_SAYS));
    const whole = JSON.stringify([...resources].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(createHash('sha256').update(whole).digest('hex')).toBe(PLUGIN_SAYS_FOR_EVERY_PRODUCT_SHA256);
  });

  it('is the product\'s resource for a listed card, and the plugin\'s bare gpu for one its table does not list, such as this computer\'s Raphael', () => {
    expect(amdPluginResource('0x7551', '0xc0')).toBe('amd.com/gpu-ai-pro-r9700');
    expect(amdPluginResource('0x164e', '0xc9')).toBe('amd.com/gpu');
  });
});

describe('the vendors whose GPUs are on a machine\'s PCI bus, from lspci', () => {
  it('names AMD alone for this computer\'s R9700 and Raphael, whatever driver is installed for another vendor', () => {
    expect(gpuVendorsOnBus(R9700_WITH_RAPHAEL_LSPCI)).toEqual(['amd']);
  });

  it('names NVIDIA for an NVIDIA card bound to any driver or none, and not for an NVIDIA device that is no display controller', () => {
    expect(gpuVendorsOnBus(pci('01:00.0', '3D controller [0302]', 'NVIDIA Corporation [10de]', 'AD102 [GeForce RTX 4090] [2684]', 'nvidia'))).toEqual(['nvidia']);
    expect(gpuVendorsOnBus(pci('01:00.0', 'VGA compatible controller [0300]', 'NVIDIA Corporation [10de]', 'GA102 [GeForce RTX 3090] [2204]'))).toEqual(['nvidia']);
    expect(gpuVendorsOnBus(pci('02:00.0', 'Audio device [0403]', 'NVIDIA Corporation [10de]', 'GA102 High Definition Audio Controller [1aef]'))).toEqual([]);
    expect(gpuVendorsOnBus('')).toEqual([]);
  });
});

const NAVI31: KfdNode = {
  properties: 'cpu_cores_count 0\nsimd_count 192\nlocal_mem_size 0\ngfx_target_version 110000\nvendor_id 4098\ndrm_render_minor 130\n',
  banks: ['heap_type 1\nsize_in_bytes 25753026560\nflags 0\n'],
  device: ['board_info', 'mem_info_vram_total'],
  ids: { device: '0x744c', revision: '0xc8' },
};

describe('the GPUs a machine reads for itself', () => {
  it('takes each NVIDIA card nvidia-smi names, with its memory and the one resource NVIDIA\'s device plugin advertises, and nothing it cannot read', () => {
    expect(nvidiaCards('NVIDIA GeForce RTX 3090, 24576\nNVIDIA GeForce RTX 3090, 24576\n\nbroken line\nNVIDIA A, not a number\n')).toEqual([
      { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu' },
      { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu' },
    ]);
  });

  it('takes the discrete AMD card, named as lspci names the card at its PCI address, with the memory its frame-buffer bank states and its product\'s resource, and leaves out the integrated GPU, which the driver gives no board of its own and an integrated GPU\'s gpu_metrics', () => {
    expect(amdDiscreteCards(Object.values(R9700_WITH_RAPHAEL), R9700_WITH_RAPHAEL_LSPCI)).toEqual({ cards: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700' }], problems: [] });
    expect(amdDiscreteCards([RAPHAEL_CPU, RAPHAEL_IGPU], R9700_WITH_RAPHAEL_LSPCI)).toEqual({ cards: [], problems: [] });
    expect(amdDiscreteCards([RAPHAEL_CPU, NAVI31], '')).toEqual({ cards: [{ vendor: 'amd', model: 'AMD gfx1100', memoryMiB: 24560, resource: 'amd.com/gpu-rx-7900-xtx' }], problems: [] });
    expect(amdDiscreteCards([{ properties: 'cpu_cores_count 4\nsimd_count 8\nvendor_id 4098\ndrm_render_minor 128\n', banks: ['heap_type 1\nsize_in_bytes 1073741824\n'], device: ['board_info'] }], '')).toEqual({ cards: [], problems: [] });
  });

  it('takes a discrete AMD card whose kernel shows no board_info by the format of its gpu_metrics table, which is a discrete card\'s, and still leaves out the integrated GPU by its own', () => {
    const boardless = (node: KfdNode): KfdNode => ({ ...node, device: node.device!.filter((entry) => entry !== 'board_info') });
    expect(amdDiscreteCards([RAPHAEL_CPU, boardless(R9700), boardless(RAPHAEL_IGPU)], R9700_WITH_RAPHAEL_LSPCI))
      .toEqual({ cards: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700' }], problems: [] });
  });

  it('says it cannot tell whether an AMD GPU is integrated when its driver states neither board_info nor a gpu_metrics table it can read, rather than leaving it out', () => {
    const { metrics: _metrics, ...unstated } = RAPHAEL_IGPU;
    expect(amdDiscreteCards([unstated], R9700_WITH_RAPHAEL_LSPCI)).toEqual({
      cards: [],
      problems: ['Koala cannot tell whether the AMD GPU gfx1036 is integrated: its driver states neither a board of its own (board_info) nor a gpu_metrics table Koala can read, so it is not offered to apps'],
    });
    expect(amdDiscreteCards([{ ...RAPHAEL_IGPU, metrics: String.fromCharCode(120, 0, 9, 1) }], '').problems).toEqual([
      'Koala cannot tell whether the AMD GPU gfx1036 is integrated: its driver states neither a board of its own (board_info) nor a gpu_metrics table Koala can read, so it is not offered to apps',
    ]);
  });

  it('names an AMD card by its gfx target when lspci could not be read', () => {
    expect(amdDiscreteCards(Object.values(R9700_WITH_RAPHAEL), undefined).cards.map((card) => card.model)).toEqual(['AMD gfx1201']);
  });

  it('says it cannot tell which resource the device plugin advertises a discrete AMD card under when the card\'s PCI ids cannot be read', () => {
    const { ids: _ids, ...unnamed } = R9700;
    expect(amdDiscreteCards([unnamed], R9700_WITH_RAPHAEL_LSPCI)).toEqual({ cards: [], problems: ['the AMD GPU gfx1201 states no PCI device and revision Koala can read, so Koala cannot say which resource AMD\'s device plugin offers it to pods under'] });
  });

  it('says it cannot tell whether an AMD GPU is discrete when its DRM device cannot be read, rather than leaving it out', () => {
    expect(amdDiscreteCards([{ properties: R9700.properties, banks: R9700.banks }], R9700_WITH_RAPHAEL_LSPCI)).toEqual({
      cards: [],
      problems: ['the AMD GPU gfx1201 has no DRM device Koala can read at /sys/class/drm/renderD128/device, so Koala cannot tell whether it is a card of its own or the processor\'s integrated GPU'],
    });
  });

  it('says it cannot tell how much memory a discrete AMD card has when it states no frame-buffer bank, rather than guessing', () => {
    expect(amdDiscreteCards([{ ...R9700, banks: [] }], R9700_WITH_RAPHAEL_LSPCI)).toEqual({ cards: [], problems: ['the AMD GPU gfx1201 states no memory of its own, so Koala cannot say how much it has'] });
  });

  it('finds the DRM device of an AMD GPU from its render minor, and none for the processor', () => {
    expect(amdDrmDevice(R9700.properties)).toBe('/sys/class/drm/renderD128/device');
    expect(amdDrmDevice(RAPHAEL_CPU.properties)).toBeUndefined();
  });

  it('names an AMD target as ROCm does', () => {
    expect(gfxName(100306)).toBe('gfx1036');
    expect(gfxName(90010)).toBe('gfx90a');
  });

  it('groups like cards and counts only those whose runtime is there', () => {
    const cards = [...nvidiaCards('RTX 3090, 24576\nRTX 3090, 24576\nRTX 4090, 24564'), ...amdDiscreteCards([NAVI31], '').cards];
    const gpus = groupedGpus(cards, (vendor) => vendor === 'amd');
    expect(gpus).toEqual([
      { vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: false },
      { vendor: 'nvidia', model: 'RTX 4090', memoryMiB: 24564, resource: 'nvidia.com/gpu', count: 1, runtime: false },
      { vendor: 'amd', model: 'AMD gfx1100', memoryMiB: 24560, resource: 'amd.com/gpu-rx-7900-xtx', count: 1, runtime: true },
    ]);
    expect(gpuCountOf(gpus, 'nvidia')).toBe(0);
    expect(gpuCountOf(gpus, 'nvidia', false)).toBe(3);
    expect(usableVendors(gpus)).toEqual(['amd']);
    expect(usableVendors(undefined)).toEqual([]);
  });
});
