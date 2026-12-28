import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localCommands } from '@koala/provision';
import { containersOn, throwawayLabel } from '@koala/provision/testing';
import { DEFAULT_MODEL_CACHES, MODEL_CACHE_ROOT } from '@koala/engine-core/downloaded-models';
import { K3S_BINARY, K3S_KILLALL, K3S_KUBECONFIG, K3S_MARKER } from '../machine-cluster.js';
import { K3S_CONFIG, K3S_MEMORY_FILE, K3S_NODE_PORTS_FILE, K3S_REGISTRIES, K3S_UNIT, MACHINE_K3S_RESET_SCRIPT } from './k3s-files.js';

const containers = containersOn(localCommands(process.env));
const REPO = path.resolve(import.meta.dirname, '../../../..');
const pins = JSON.parse(readFileSync(path.join(REPO, 'dependencies.pins.json'), 'utf8')) as { components: { kind: string; name: string; version: string }[] };
const NODE_IMAGE = `node:${pins.components.find((pin) => pin.kind === 'image' && pin.name === 'node')!.version}`;
const RESET = '/usr/local/lib/koala-under-test/reset.sh';
const RAN = '/ran';
const SYSTEMCTL = '/usr/local/bin/systemctl';

const THE_CLUSTERS = [
  '/var/lib/rancher/k3s/server/db/state.db',
  '/var/lib/rancher/k3s/server/token',
  '/var/lib/rancher/k3s/server/tls/server-ca.key',
  '/var/lib/rancher/k3s/agent/containerd/io.containerd.content.v1.content/blobs/sha256/an-image-layer',
  '/var/lib/rancher/k3s/agent/containerd/io.containerd.metadata.v1.bolt/meta.db',
  '/var/lib/rancher/k3s/agent/containerd/io.containerd.grpc.v1.cri/sandboxes/a-pod/config.json',
  '/var/lib/rancher/k3s/storage/pvc-of-an-app/its-data',
  '/var/lib/kubelet/pods/a-pod/volumes/a-secret/password',
  '/run/k3s/containerd/containerd.sock',
  '/run/flannel/subnet.env',
  K3S_KUBECONFIG,
  '/etc/rancher/node/password',
];

const KEPT = [
  K3S_BINARY,
  K3S_KILLALL,
  K3S_MARKER,
  K3S_UNIT,
  K3S_CONFIG,
  K3S_NODE_PORTS_FILE,
  K3S_MEMORY_FILE,
  K3S_REGISTRIES,
  ...DEFAULT_MODEL_CACHES.map((cache) => `${MODEL_CACHE_ROOT}/${cache}/acme-tiny/model.safetensors`),
  `${MODEL_CACHE_ROOT}/another-app-model-cache/acme-large/model.gguf`,
];

const started: string[] = [];
afterEach(async () => {
  for (const name of started.splice(0)) await containers.remove(name);
});

async function machineWithACluster(): Promise<{ asRoot(script: string, input?: string): Promise<string>; files(): Promise<string[]> }> {
  const name = `koala-k3s-reset-${randomUUID().slice(0, 8)}`;
  await containers.run(name, [...throwawayLabel(), NODE_IMAGE, 'sleep', 'infinity']);
  started.push(name);
  const asRoot = (script: string, input?: string) => containers.exec(name, ['sh', '-c', script], { user: '0', ...(input === undefined ? {} : { input }) });
  for (const file of [...THE_CLUSTERS, ...KEPT]) await asRoot(`mkdir -p "$(dirname ${file})" && printf kept > ${file}`);
  await asRoot(`printf '#!/bin/sh\\necho "systemctl $*" >> ${RAN}\\n' > ${SYSTEMCTL} && chmod +x ${SYSTEMCTL}`);
  await asRoot(`printf '#!/bin/sh\\necho killall >> ${RAN}\\n' > ${K3S_KILLALL} && chmod +x ${K3S_KILLALL}`);
  await asRoot(`mkdir -p "$(dirname ${RESET})" && cat > ${RESET} && chmod +x ${RESET}`, MACHINE_K3S_RESET_SCRIPT);
  const roots = ['/var/lib/rancher', '/var/lib/kubelet', '/run/k3s', '/run/flannel', '/etc/rancher', '/etc/koala', K3S_BINARY, K3S_KILLALL, K3S_UNIT];
  return {
    asRoot,
    files: async () => (await asRoot(`for root in ${roots.join(' ')}; do [ -e "$root" ] && find "$root" -type f; done; true`)).split('\n').filter(Boolean).sort(),
  };
}

describe('starting a machine\'s cluster over, run as root on a machine of its own', () => {
  it('leaves nothing of the old cluster, and keeps k3s, its settings, the registries it pulls images through and every downloaded model', async () => {
    const machine = await machineWithACluster();
    expect(await machine.files()).toEqual([...THE_CLUSTERS, ...KEPT].sort());
    await machine.asRoot(RESET);
    expect(await machine.files()).toEqual([...KEPT].sort());
    expect((await machine.asRoot(`cat ${RAN}`)).trim().split('\n')).toEqual(['systemctl stop k3s', 'killall']);
  });

  it('removes nothing when k3s could not be stopped', async () => {
    const machine = await machineWithACluster();
    await machine.asRoot(`printf '#!/bin/sh\\nexit 1\\n' > ${SYSTEMCTL}`);
    await expect(machine.asRoot(RESET)).rejects.toThrow();
    expect(await machine.files()).toEqual([...THE_CLUSTERS, ...KEPT].sort());
  });
});
