import { GPU_VENDOR_LABELS, GPU_VENDORS, gpuCountOf, type GpuVendor } from '@koala/engine-core';
import type { ImmichMlDevice } from 'cdktf-infra/immich-images';
import type { ClusterMetadata, DeploymentMetadata, ImmichMl } from '../../platform/index.js';
import { gpuDeployRefusal } from './cluster-gpus.js';

type Reported = Pick<ClusterMetadata, 'name' | 'machineId' | 'gpus' | 'gpuProblems' | 'gpusWithoutDriver'>;

const DEVICE_OF: Record<GpuVendor, { device: Exclude<ImmichMlDevice, 'cpu'>; image: string }> = {
  nvidia: { device: 'cuda', image: 'CUDA' },
  amd: { device: 'rocm', image: 'ROCm' },
};

const onCpu = (why: string): ImmichMl => ({ device: 'cpu', says: `Smart search and face recognition run on the CPU, through Immich's CPU image: ${why}.` });

const plural = (count: number, label: string) => `${count} ${label} GPU${count === 1 ? '' : 's'}`;

function whyNone(cluster: Reported): string {
  const bare = cluster.gpusWithoutDriver ?? [];
  if (bare.length) return `${cluster.name} has ${bare.map((gpu) => `${gpu.count} × ${GPU_VENDOR_LABELS[gpu.vendor]} ${gpu.device}`).join(', ')} whose driver is not installed`;
  const problems = cluster.gpuProblems?.length ? `: ${cluster.gpuProblems.join('; ')}` : '';
  return `${cluster.name} reports no NVIDIA or AMD GPU${problems}`;
}

export function resolveImmichDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'immich' || dep.immichMl) return dep;
  return { ...dep, immichMl: onCpu("this Immich was installed before Koala ran them. Deploy it again and Koala puts them on one of the machine's GPUs if it can") };
}

export function immichMlOf(cluster: Reported): ImmichMl {
  if (!cluster.machineId) return onCpu(`only a machine's own cluster gives apps a GPU, and ${cluster.name} is not one`);
  if (!cluster.gpus) return onCpu(`${cluster.name} has not said which GPUs it has yet. Once it has, deploy Immich again and it uses one if it can`);
  const present = GPU_VENDORS.filter((vendor) => gpuCountOf(cluster.gpus, vendor, false) > 0);
  if (!present.length) return onCpu(whyNone(cluster));
  const refusals: string[] = [];
  for (const vendor of present) {
    const decided = gpuDeployRefusal(cluster, { count: 1, vendor, appType: 'immich' });
    if ('refused' in decided) {
      refusals.push(decided.refused);
      continue;
    }
    const model = cluster.gpus.find((gpu) => gpu.vendor === vendor && gpu.resource === decided.resource)?.model ?? GPU_VENDOR_LABELS[vendor];
    const { device, image } = DEVICE_OF[vendor];
    return { device, resource: decided.resource, says: `Smart search and face recognition run on one of ${cluster.name}'s ${model} GPUs, through Immich's ${image} image.` };
  }
  const nvidia = gpuCountOf(cluster.gpus, 'nvidia', false);
  if (nvidia > 0 && gpuCountOf(cluster.gpus, 'nvidia') === 0 && present.length === 1) {
    return onCpu(`${cluster.name} has ${plural(nvidia, 'NVIDIA')}, and pods there cannot be given them yet: NVIDIA's CDI support is not installed. Run the command from My Machines again on it, which offers to install it (the NVIDIA Container Toolkit), then deploy Immich again`);
  }
  return onCpu(`Koala cannot give it one of ${cluster.name}'s GPUs. ${refusals.join(' ').replace(/\.$/, '')}`);
}
