import { DependencyDownError, failureOf, type ClusterMetadata, type DeploymentMetadata } from '../../platform/index.js';
import { CapacityError } from '../lib/cluster-capacity.js';
import { contextAskRefusal, largestContext, modelShapeOf, VLLM_GPU_MEMORY_UTILIZATION, type ContextFit, type GpuShare, type ServerSettings } from '../lib/context-fit.js';
import { getHfModelConfig, getHfWeightBytes } from '../lib/huggingface.js';
import { radianceFormatRefusal } from '../lib/radiance-formats.js';

const MiB = 1024 ** 2;

interface ModelAsk {
  model: string;
  revision: string | undefined;
  token: string | undefined;
  gpuCount: number;
  settings: ServerSettings;
  asked: number | undefined;
  field: 'vllmMaxModelLen' | 'tabbyMaxSeqLen' | 'radianceMaxModelLen';
}

function modelAskOf(dep: DeploymentMetadata): ModelAsk | undefined {
  if (dep.appType === 'vllm' && dep.vllmModel) {
    return {
      model: dep.vllmModel, revision: undefined, token: dep.vllmHfToken, gpuCount: Number(dep.vllmGpuCount),
      settings: { server: 'vllm', gpuMemoryUtilization: dep.vllmGpuMemUtil ?? VLLM_GPU_MEMORY_UTILIZATION, dtype: dep.vllmDtype },
      asked: dep.vllmMaxModelLen, field: 'vllmMaxModelLen',
    };
  }
  if (dep.appType === 'tabbyapi' && dep.tabbyModel) {
    if (!dep.tabbyCacheMode) throw new CapacityError(`${dep.name} has no cache mode recorded, so its context cannot be planned: say FP16, Q8, Q6 or Q4`);
    return {
      model: dep.tabbyModel, revision: dep.tabbyRevision, token: dep.tabbyHfToken, gpuCount: Number(dep.tabbyGpuCount),
      settings: { server: 'tabbyapi', cacheMode: dep.tabbyCacheMode },
      asked: dep.tabbyMaxSeqLen, field: 'tabbyMaxSeqLen',
    };
  }
  if (dep.appType === 'radiance' && dep.radianceModel) {
    if (!dep.radianceKvCacheDtype) throw new CapacityError(`${dep.name} has no KV cache type recorded, so its context cannot be planned: say bf16 or i8`);
    return {
      model: dep.radianceModel, revision: undefined, token: dep.radianceHfToken, gpuCount: Number(dep.radianceGpuCount),
      settings: { server: 'radiance', kvCacheDtype: dep.radianceKvCacheDtype },
      asked: dep.radianceMaxModelLen, field: 'radianceMaxModelLen',
    };
  }
  return undefined;
}

function gpuShareOf(cluster: Pick<ClusterMetadata, 'name' | 'gpus'>, resource: string, count: number): GpuShare {
  const cards = (cluster.gpus ?? []).filter((gpu) => gpu.resource === resource && gpu.runtime);
  const smallest = cards.reduce<(typeof cards)[number] | undefined>((least, gpu) => (!least || gpu.memoryMiB < least.memoryMiB ? gpu : least), undefined);
  if (!smallest) throw new CapacityError(`${cluster.name} reports no GPU offered as ${resource}, so how much memory the model has cannot be said`);
  return { model: smallest.model, memoryBytes: smallest.memoryMiB * MiB, count };
}

async function fromHuggingFace<T>(model: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof DependencyDownError) throw err;
    throw new CapacityError(`Koala could not read ${model} from Hugging Face to plan its context: ${failureOf(err).reason}`);
  }
}

export async function contextFitOf(dep: DeploymentMetadata, cluster: Pick<ClusterMetadata, 'name' | 'gpus'>, resource: string): Promise<ContextFit | undefined> {
  const ask = modelAskOf(dep);
  if (!ask) return undefined;
  const [weightBytes, config] = await fromHuggingFace(ask.model, () => Promise.all([
    getHfWeightBytes(ask.model, ask.revision, ask.token),
    getHfModelConfig(ask.model, ask.revision, ask.token),
  ]));
  const refused = ask.settings.server === 'radiance' ? radianceFormatRefusal(ask.model, config) : undefined;
  if (refused) return { fits: false, reason: refused };
  const shape = modelShapeOf(config);
  if ('problem' in shape) throw new CapacityError(`Koala cannot plan ${ask.model}'s context: ${shape.problem}.`);
  return largestContext({ gpus: gpuShareOf(cluster, resource, ask.gpuCount), weightBytes, shape, settings: ask.settings });
}

export async function planContext(dep: DeploymentMetadata, cluster: Pick<ClusterMetadata, 'name' | 'gpus'>, resource: string): Promise<void> {
  const ask = modelAskOf(dep);
  const fit = await contextFitOf(dep, cluster, resource);
  if (!ask || !fit) return;
  if (!fit.fits) throw new CapacityError(fit.reason);
  const refused = contextAskRefusal(fit, ask.asked);
  if (refused) throw new CapacityError(refused);
  if (ask.asked === undefined) dep[ask.field] = fit.maxContext;
}
