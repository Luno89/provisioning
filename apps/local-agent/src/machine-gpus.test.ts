import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { amdDrmDevice, LSPCI_QUERY, type KfdNode } from '@koala/engine-core';
import { R9700, R9700_WITH_RAPHAEL, R9700_WITH_RAPHAEL_LSPCI, RAPHAEL_CPU, RAPHAEL_IGPU } from '@koala/engine-core/testing/amd-sysfs';
import { KFD_NODES, machineGpus, NVIDIA_CDI_HOOK, NVIDIA_RUNTIME, type GpuProbe } from './machine-gpus.js';

const missing = () => Object.assign(new Error('spawn nvidia-smi ENOENT'), { code: 'ENOENT' });

const SMI_SAYS = 'nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits exited 9: NVIDIA-SMI has failed because it couldn\'t communicate with the NVIDIA driver. Make sure that the latest NVIDIA driver is installed and running.';
const SMI_FAILED = new Error(`${SMI_SAYS}\n`);
const BOUND_3090 = 'Slot:\t01:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tNVIDIA Corporation [10de]\nDevice:\tGA102 [GeForce RTX 3090] [2204]\nDriver:\tnvidia\nModule:\tnvidia\n';

const NO_DRIVER_3090 ='Slot:\t01:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tNVIDIA Corporation [10de]\nDevice:\tGA102 [GeForce RTX 3090] [2204]\nModule:\tnouveau\n';

function sysfs(kfd: Record<string, KfdNode>): { files: Map<string, string>; dirs: Map<string, string[]> } {
  const files = new Map<string, string>();
  const dirs = new Map<string, string[]>([[KFD_NODES, Object.keys(kfd)]]);
  for (const [name, node] of Object.entries(kfd)) {
    files.set(`${KFD_NODES}/${name}/properties`, node.properties);
    dirs.set(`${KFD_NODES}/${name}/mem_banks`, node.banks.map((_, bank) => String(bank)));
    node.banks.forEach((bank, at) => files.set(`${KFD_NODES}/${name}/mem_banks/${at}/properties`, bank));
    const device = amdDrmDevice(node.properties);
    if (device && node.device) dirs.set(device, [...node.device]);
    if (device && node.ids) {
      files.set(`${device}/device`, node.ids.device);
      files.set(`${device}/revision`, node.ids.revision);
    }
    if (device && node.metrics !== undefined) files.set(`${device}/gpu_metrics`, node.metrics);
  }
  return { files, dirs };
}

const THIS_R9700 = { vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
const RTX_3090 = { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu' };

function probe(opts: { smi?: string | Error; kfd?: Record<string, KfdNode>; kfdUnreadable?: boolean; cdi?: boolean; runtime?: boolean; lspci?: string | Error; platform?: NodeJS.Platform }) {
  const tree = sysfs(opts.kfd ?? {});
  const machine = mock<GpuProbe>({ platform: opts.platform ?? 'linux' });
  machine.run.mockImplementation(async (file, args) => {
    if (file === 'lspci' && args.join(' ') === LSPCI_QUERY.join(' ')) {
      if (opts.lspci instanceof Error) throw opts.lspci;
      return opts.lspci ?? '';
    }
    if (file !== 'nvidia-smi') throw new Error(file);
    if (opts.smi instanceof Error || opts.smi === undefined) throw opts.smi ?? missing();
    return opts.smi;
  });
  machine.exists.mockImplementation(async (path) => (path === KFD_NODES && Boolean(opts.kfd || opts.kfdUnreadable)) || (Boolean(opts.cdi) && path === NVIDIA_CDI_HOOK) || (Boolean(opts.runtime) && path === NVIDIA_RUNTIME));
  machine.list.mockImplementation(async (dir) => {
    if (opts.kfdUnreadable) throw new Error('EACCES: permission denied');
    const entries = tree.dirs.get(dir);
    if (!entries) throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${dir}'`), { code: 'ENOENT' });
    return entries;
  });
  machine.read.mockImplementation(async (path) => {
    const file = tree.files.get(path);
    if (file === undefined) throw new Error(path);
    return file;
  });
  return machine;
}

describe('what a machine says about its GPUs', () => {
  it('has none and no problem when it has no NVIDIA driver and no AMD kernel driver', async () => {
    expect(await machineGpus(probe({}))).toEqual({ gpus: [], problems: [], withoutDriver: [] });
  });

  it('says the NVIDIA driver needs fixing when an NVIDIA card is on the bus and nvidia-smi is there but does not answer, rather than calling it no GPU', async () => {
    const report = await machineGpus(probe({ smi: SMI_FAILED, lspci: BOUND_3090 }));
    expect(report).toEqual({ gpus: [], problems: [`nvidia-smi is installed but does not answer, so the NVIDIA driver needs fixing: ${SMI_SAYS}`], withoutDriver: [] });
  });

  it('says nothing is wrong when nvidia-smi is left installed and does not answer on a machine with no NVIDIA card, as here after its NVIDIA cards were swapped for an AMD one', async () => {
    expect(await machineGpus(probe({ smi: SMI_FAILED, lspci: R9700_WITH_RAPHAEL_LSPCI, kfd: R9700_WITH_RAPHAEL }))).toEqual({
      gpus: [THIS_R9700],
      problems: [],
      withoutDriver: [],
    });
  });

  it('still says the NVIDIA driver needs fixing when nvidia-smi does not answer and lspci cannot say whether an NVIDIA card is there', async () => {
    const report = await machineGpus(probe({ smi: SMI_FAILED, lspci: Object.assign(new Error('spawn lspci ENOENT'), { code: 'ENOENT' }) }));
    expect(report.problems).toEqual([`nvidia-smi is installed but does not answer, so the NVIDIA driver needs fixing: ${SMI_SAYS}`, 'lspci is not installed here, so Koala cannot tell whether a GPU here is missing its driver']);
  });

  it('says the AMD cards cannot be read when the kernel driver is there but its topology is not readable', async () => {
    expect(await machineGpus(probe({ kfdUnreadable: true }))).toEqual({ gpus: [], problems: ['the AMD kernel driver is loaded but its GPU list cannot be read: EACCES: permission denied'], withoutDriver: [] });
  });

  it('leaves the integrated AMD GPU out and keeps the NVIDIA cards, usable once NVIDIA\'s CDI hook and its container runtime are installed', async () => {
    const kfd = { 0: RAPHAEL_CPU, 1: RAPHAEL_IGPU };
    const report = await machineGpus(probe({ smi: 'NVIDIA GeForce RTX 3090, 24576\nNVIDIA GeForce RTX 3090, 24576\n', kfd, cdi: true, runtime: true }));
    expect(report).toEqual({ gpus: [{ ...RTX_3090, count: 2, runtime: true }], problems: [], withoutDriver: [] });
  });

  it('takes neither NVIDIA\'s CDI hook nor its container runtime alone as a way to give pods the GPUs: pods get them through CDI, and the device plugin runs under the runtime', async () => {
    const one = [{ ...RTX_3090, count: 1, runtime: false }];
    expect((await machineGpus(probe({ smi: 'NVIDIA GeForce RTX 3090, 24576\n', runtime: true }))).gpus).toEqual(one);
    expect((await machineGpus(probe({ smi: 'NVIDIA GeForce RTX 3090, 24576\n', cdi: true }))).gpus).toEqual(one);
  });

  it('counts the discrete AMD card, which needs no runtime of its own, named as lspci names it, with its memory from its bank and the resource AMD\'s device plugin offers its product under, and leaves the processor\'s integrated GPU out', async () => {
    expect(await machineGpus(probe({ kfd: R9700_WITH_RAPHAEL, lspci: R9700_WITH_RAPHAEL_LSPCI }))).toEqual({ gpus: [THIS_R9700], problems: [], withoutDriver: [] });
  });

  it('tells the discrete AMD card from the integrated GPU by their gpu_metrics tables on a kernel that shows no board_info', async () => {
    const boardless = (node: KfdNode): KfdNode => ({ ...node, device: node.device!.filter((entry) => entry !== 'board_info') });
    expect(await machineGpus(probe({ kfd: { 0: RAPHAEL_CPU, 1: boardless(R9700), 2: boardless(RAPHAEL_IGPU) }, lspci: R9700_WITH_RAPHAEL_LSPCI }))).toEqual({ gpus: [THIS_R9700], problems: [], withoutDriver: [] });
  });

  it('says it cannot tell whether an AMD GPU with no board_info is integrated when its gpu_metrics table cannot be read', async () => {
    const machine = probe({ kfd: R9700_WITH_RAPHAEL, lspci: R9700_WITH_RAPHAEL_LSPCI });
    const read = machine.read.getMockImplementation()!;
    machine.read.mockImplementation(async (path) => {
      if (path === '/sys/class/drm/renderD129/device/gpu_metrics') throw new Error(`EACCES: permission denied, open '${path}'`);
      return read(path);
    });
    expect(await machineGpus(machine)).toEqual({
      gpus: [THIS_R9700],
      problems: ['Koala cannot tell whether the AMD GPU gfx1036 is integrated: its driver states neither a board of its own (board_info) nor a gpu_metrics table Koala can read, so it is not offered to apps'],
      withoutDriver: [],
    });
  });

  it('says it cannot say which resource a discrete AMD card is offered under when its PCI ids cannot be read', async () => {
    const machine = probe({ kfd: R9700_WITH_RAPHAEL, lspci: R9700_WITH_RAPHAEL_LSPCI });
    const read = machine.read.getMockImplementation()!;
    machine.read.mockImplementation(async (path) => {
      if (path === '/sys/class/drm/renderD128/device/revision') throw new Error(`EACCES: permission denied, open '${path}'`);
      return read(path);
    });
    expect(await machineGpus(machine)).toEqual({ gpus: [], problems: ['the AMD GPU gfx1201 states no PCI device and revision Koala can read, so Koala cannot say which resource AMD\'s device plugin offers it to pods under'], withoutDriver: [] });
  });

  it('says which part of the AMD kernel driver\'s GPU list cannot be read, and still counts the cards it can read', async () => {
    const machine = probe({ kfd: R9700_WITH_RAPHAEL, lspci: R9700_WITH_RAPHAEL_LSPCI });
    const read = machine.read.getMockImplementation()!;
    machine.read.mockImplementation(async (path) => {
      if (path === `${KFD_NODES}/2/properties` || path === `${KFD_NODES}/0/mem_banks/0/properties`) throw new Error(`EACCES: permission denied, open '${path}'`);
      return read(path);
    });
    expect(await machineGpus(machine)).toEqual({
      gpus: [THIS_R9700],
      problems: [
        `the AMD kernel driver lists node 0 but it cannot be read: EACCES: permission denied, open '${KFD_NODES}/0/mem_banks/0/properties'`,
        `the AMD kernel driver lists node 2 but it cannot be read: EACCES: permission denied, open '${KFD_NODES}/2/properties'`,
      ],
      withoutDriver: [],
    });
  });

  it('says it cannot tell whether an AMD GPU is a card of its own when its DRM device cannot be read', async () => {
    const report = await machineGpus(probe({ kfd: { 0: RAPHAEL_CPU, 1: { properties: R9700.properties, banks: R9700.banks } } }));
    expect(report).toEqual({ gpus: [], problems: ['the AMD GPU gfx1201 has no DRM device Koala can read at /sys/class/drm/renderD128/device, so Koala cannot tell whether it is a card of its own or the processor\'s integrated GPU'], withoutDriver: [] });
  });

  it('says an NVIDIA card is there without its driver when lspci sees it and nvidia-smi is not installed', async () => {
    expect(await machineGpus(probe({ lspci: NO_DRIVER_3090 }))).toEqual({ gpus: [], problems: [], withoutDriver: [{ vendor: 'nvidia', device: 'GA102 [GeForce RTX 3090]', count: 1 }] });
  });

  it('says it cannot tell whether a GPU is missing its driver when lspci is not installed, rather than calling it no GPU', async () => {
    const report = await machineGpus(probe({ lspci: Object.assign(new Error('spawn lspci ENOENT'), { code: 'ENOENT' }) }));
    expect(report).toEqual({ gpus: [], problems: ['lspci is not installed here, so Koala cannot tell whether a GPU here is missing its driver'], withoutDriver: [] });
  });

  it('says lspci failed when it does not answer', async () => {
    const report = await machineGpus(probe({ lspci: new Error('lspci: Cannot open /sys/bus/pci/devices\nmore') }));
    expect(report).toEqual({ gpus: [], problems: ['lspci does not answer, so Koala cannot tell whether a GPU here is missing its driver: lspci: Cannot open /sys/bus/pci/devices'], withoutDriver: [] });
  });

  it('looks for no PCI cards on macOS, whose GPUs come with the system\'s own driver', async () => {
    const machine = probe({ platform: 'darwin', lspci: NO_DRIVER_3090 });
    expect(await machineGpus(machine)).toEqual({ gpus: [], problems: [], withoutDriver: [] });
    expect(machine.run.mock.calls.map(([file]) => file)).not.toContain('lspci');
  });
});
