import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { AMDGPU_IDS, AMDGPU_IDS_OF, amdDrmDevice, type KfdNode } from '@koala/engine-core';
import { R9700_WITH_RAPHAEL, R9700_WITH_RAPHAEL_LSPCI } from '@koala/engine-core/testing/amd-sysfs';

const containers = containersOn(localCommands(process.env));
const REPO = path.resolve(import.meta.dirname, '../../..');
const pins = JSON.parse(readFileSync(path.join(REPO, 'dependencies.pins.json'), 'utf8')) as { components: { kind: string; name: string; version: string; source?: string; sha256?: string }[] };
const NODE_IMAGE = `node:${pins.components.find((pin) => pin.kind === 'image' && pin.name === 'node')!.version}`;
const READER = path.join(REPO, 'apps/local-agent/src/testing/read-gpus.ts');
const TSX = path.join(REPO, 'node_modules/tsx/dist/cli.mjs');
const TWO_CARDS = 'printf "NVIDIA GeForce RTX 3090, 24576\\nNVIDIA GeForce RTX 3090, 24576\\n"';
const card = (slot: string, driver: string): string => `Slot:\t${slot}\nClass:\tVGA compatible controller [0300]\nVendor:\tNVIDIA Corporation [10de]\nDevice:\tGA102 [GeForce RTX 3090] [2204]\nDriver:\t${driver}\nModule:\tnouveau\nModule:\tnvidia\n`;
const TWO_CARDS_ON_PCI = `${card('01:00.0', 'nvidia')}\n${card('06:00.0', 'nvidia')}`;

const started: string[] = [];
const made: string[] = [];
afterEach(async () => {
  for (const name of started.splice(0)) await containers.remove(name);
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function machine(nvidiaSmi: string | undefined, cdi: boolean, runtime = true, lspci = TWO_CARDS_ON_PCI, kfd: Record<string, KfdNode> = {}): Promise<unknown> {
  const name = `koala-gpu-read-${randomUUID().slice(0, 8)}`;
  const coverage = process.env.NODE_V8_COVERAGE;
  const sys = mkdtempSync(path.join(tmpdir(), 'koala-gpu-sys-'));
  made.push(sys);
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(sys, file)), { recursive: true });
    writeFileSync(path.join(sys, file), content);
  };
  mkdirSync(path.join(sys, 'kfd'));
  mkdirSync(path.join(sys, 'drm'));
  for (const [node, { properties, banks, device, ids, metrics }] of Object.entries(kfd)) {
    write(`kfd/kfd/topology/nodes/${node}/properties`, properties);
    for (const [at, bank] of banks.entries()) write(`kfd/kfd/topology/nodes/${node}/mem_banks/${at}/properties`, bank);
    const drm = amdDrmDevice(properties);
    if (!drm) continue;
    const at = path.relative('/sys/class', drm);
    for (const entry of device ?? []) write(`${at}/${entry}`, '');
    if (ids) {
      write(`${at}/device`, ids.device);
      write(`${at}/revision`, ids.revision);
    }
    if (metrics !== undefined) write(`${at}/gpu_metrics`, metrics);
  }
  await containers.run(name, [
    ...throwawayLabel(), '--user', `${process.getuid!()}:${process.getgid!()}`, '-v', `${REPO}:${REPO}:ro`,
    '-v', `${path.join(sys, 'kfd')}:/sys/class/kfd:ro`, '-v', `${path.join(sys, 'drm')}:/sys/class/drm:ro`,
    ...(coverage ? ['-v', `${coverage}:${coverage}`, '-e', `NODE_V8_COVERAGE=${coverage}`] : []),
    NODE_IMAGE, 'sleep', 'infinity',
  ]);
  started.push(name);
  const asRoot = (script: string, ...args: string[]) => containers.exec(name, ['sh', '-c', script, ...args], { user: '0' });
  if (nvidiaSmi !== undefined) await asRoot(`printf '#!/bin/sh\\n%s\\n' '${nvidiaSmi}' > /usr/local/bin/nvidia-smi && chmod +x /usr/local/bin/nvidia-smi`);
  await asRoot('printf "%s" "$1" > /usr/local/share/pci-cards && printf \'#!/bin/sh\\n[ "$*" = "-vmmnnk" ] || exit 64\\ncat /usr/local/share/pci-cards\\n\' > /usr/local/bin/lspci && chmod +x /usr/local/bin/lspci', 'sh', lspci);
  if (runtime) await asRoot('printf "#!/bin/sh\\n" > /usr/bin/nvidia-container-runtime && chmod +x /usr/bin/nvidia-container-runtime');
  if (cdi) await asRoot('printf "#!/bin/sh\\n" > /usr/bin/nvidia-cdi-hook && chmod +x /usr/bin/nvidia-cdi-hook');
  const stdout = await containers.exec(name, ['node', TSX, READER], { env: { HOME: '/tmp' } });
  return JSON.parse(stdout.split('\n').at(-1)!);
}

describe('the product table the machine names AMD resources from', () => {
  it('is the amdgpu.ids in the AMD device plugin image Koala pins, so a card\'s resource is the one that plugin advertises', async () => {
    const plugin = pins.components.find((pin) => pin.kind === 'image' && pin.name === 'amd-device-plugin')!;
    const image = `${plugin.source!.replace(/^docker\.io\//, '').replace(/:[^:/]+$/, '')}@sha256:${plugin.sha256!}`;
    const table = await containers.runToEnd(['--entrypoint', 'cat', image, '/usr/share/libdrm/amdgpu.ids']);
    expect(AMDGPU_IDS_OF).toBe(`rocm/k8s-device-plugin:${plugin.version}`);
    expect(table.trim()).toBe(AMDGPU_IDS.trim());
  });
});

describe('the GPUs a machine reports, read by the agent on a machine of its own', () => {
  it('reports two NVIDIA cards as usable once NVIDIA\'s CDI hook and its container runtime are installed, and not usable with only one of them', async () => {
    const rtx = { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2 };
    expect(await machine(TWO_CARDS, true)).toEqual({ gpus: [{ ...rtx, runtime: true }], problems: [], withoutDriver: [] });
    expect(await machine(TWO_CARDS, false)).toEqual({ gpus: [{ ...rtx, runtime: false }], problems: [], withoutDriver: [] });
    expect(await machine(TWO_CARDS, true, false)).toEqual({ gpus: [{ ...rtx, runtime: false }], problems: [], withoutDriver: [] });
  });

  it('says the NVIDIA driver needs fixing when nvidia-smi is there but does not answer, rather than reporting no GPU', async () => {
    const report = await machine('echo "NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver" >&2; exit 9', true) as { gpus: unknown[]; problems: string[] };
    expect(report.gpus).toEqual([]);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toMatch(/^nvidia-smi is installed but does not answer, so the NVIDIA driver needs fixing: /);
  });

  it('reports this computer\'s discrete AMD card alone, and nothing wrong, with nvidia-smi left installed and not answering and no NVIDIA card on its bus', async () => {
    const report = await machine('echo "NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver" >&2; exit 9', false, false, R9700_WITH_RAPHAEL_LSPCI, R9700_WITH_RAPHAEL);
    expect(report).toEqual({ gpus: [{ vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true }], problems: [], withoutDriver: [] });
  });

  it('reports an NVIDIA card whose driver is not installed, as lspci sees it bound to nouveau, with no nvidia-smi', async () => {
    expect(await machine(undefined, false, false, card('01:00.0', 'nouveau'))).toEqual({ gpus: [], problems: [], withoutDriver: [{ vendor: 'nvidia', device: 'GA102 [GeForce RTX 3090]', count: 1 }] });
  });
});
