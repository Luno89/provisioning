import { DependencyDownError, failureOf, type ClusterMetadata, type DeploymentMetadata, type JsonRecord } from '../../platform/index.js';
import { CapacityError } from '../lib/cluster-capacity.js';
import { contextAskRefusal, largestContext, modelShapeOf, VLLM_GPU_MEMORY_UTILIZATION, wholeModelFit, type ContextFit, type GpuShare, type ServerSettings } from '../lib/context-fit.js';
import { CHAT_PIPELINES, getHfModelConfig, getHfWeightBytes, hfPipelineOf, radConfigOfFile, radFileBytes } from '../lib/huggingface.js';

const MiB = 1024 ** 2;

interface ModelAsk {
  model: string;
  revision: string | undefined;
  file?: string | undefined;
  token: string | undefined;
  gpuCount: number;
  settings: ServerSettings;
  asked: number | undefined;
  field: 'vllmMaxModelLen' | 'tabbyMaxSeqLen' | 'radianceMaxModelLen';
}

const CONTEXT_FIELDS: Partial<Record<string, ModelAsk['field']>> = { vllm: 'vllmMaxModelLen', tabbyapi: 'tabbyMaxSeqLen', radiance: 'radianceMaxModelLen' };

export function takeRequestedContext(dep: Pick<DeploymentMetadata, 'appType' | ModelAsk['field']>, request: { [K in ModelAsk['field']]?: number }): void {
  const field = CONTEXT_FIELDS[dep.appType ?? ''];
  if (!field) return;
  const asked = request[field];
  if (asked === undefined) delete dep[field];
  else dep[field] = asked;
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
    if (!dep.radianceFile) throw new CapacityError(`${dep.name} names no .rad file of ${dep.radianceModel} for Radiance to serve: pick one`);
    return {
      model: dep.radianceModel, revision: undefined, file: dep.radianceFile, token: dep.radianceHfToken, gpuCount: Number(dep.radianceGpuCount),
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

type ModelRead =
  | { kind: 'chat'; weightBytes: number; config: JsonRecord; source: string; pipeline?: string }
  | { kind: 'whole'; weightBytes: number; pipeline: string }
  | { kind: 'refused'; reason: string; pipeline: string };

async function modelReadOf(ask: ModelAsk): Promise<ModelRead> {
  const { file } = ask;
  if (!file) {
    const [weightBytes, config] = await fromHuggingFace(ask.model, () => Promise.all([
      getHfWeightBytes(ask.model, ask.revision, ask.token),
      getHfModelConfig(ask.model, ask.revision, ask.token),
    ]));
    return { kind: 'chat', weightBytes, config, source: 'config.json' };
  }
  const [weightBytes, pipeline] = await fromHuggingFace(ask.model, () => Promise.all([
    radFileBytes(ask.model, file, ask.token),
    hfPipelineOf(ask.model, ask.token),
  ]));
  if (!(CHAT_PIPELINES as readonly string[]).includes(pipeline)) return { kind: 'whole', weightBytes, pipeline };
  const header = await fromHuggingFace(ask.model, () => radConfigOfFile(ask.model, file, ask.token));
  if ('problem' in header) return { kind: 'refused', reason: header.problem, pipeline };
  return { kind: 'chat', weightBytes, pipeline, config: header.config, source: `${file} header` };
}

interface Planned {
  ask: ModelAsk;
  fit: ContextFit;
  pipeline?: string | undefined;
}

async function plannedOf(dep: DeploymentMetadata, cluster: Pick<ClusterMetadata, 'name' | 'gpus'>, resource: string): Promise<Planned | undefined> {
  const ask = modelAskOf(dep);
  if (!ask) return undefined;
  const read = await modelReadOf(ask);
  if (read.kind === 'refused') return { ask, fit: { fits: false, reason: read.reason }, pipeline: read.pipeline };
  const gpus = gpuShareOf(cluster, resource, ask.gpuCount);
  if (read.kind === 'whole') return { ask, fit: wholeModelFit({ gpus, weightBytes: read.weightBytes, server: ask.settings.server, does: read.pipeline }), pipeline: read.pipeline };
  const shape = modelShapeOf(read.config, read.source);
  if ('problem' in shape) throw new CapacityError(`Koala cannot plan ${ask.model}'s context: ${shape.problem}.`);
  return { ask, fit: largestContext({ gpus, weightBytes: read.weightBytes, shape, settings: ask.settings }), pipeline: read.pipeline };
}

export async function contextFitOf(dep: DeploymentMetadata, cluster: Pick<ClusterMetadata, 'name' | 'gpus'>, resource: string): Promise<ContextFit | undefined> {
  return (await plannedOf(dep, cluster, resource))?.fit;
}

export async function planContext(dep: DeploymentMetadata, cluster: Pick<ClusterMetadata, 'name' | 'gpus'>, resource: string): Promise<void> {
  const planned = await plannedOf(dep, cluster, resource);
  if (!planned) return;
  const { ask, fit, pipeline } = planned;
  if (!fit.fits) throw new CapacityError(fit.reason);
  if (pipeline) dep.radiancePipeline = pipeline;
  if ('noContext' in fit) {
    if (ask.asked !== undefined) throw new CapacityError(`${ask.model} does ${dep.radiancePipeline}, not chat, so it takes no context length: leave it blank.`);
    return;
  }
  const refused = contextAskRefusal(fit, ask.asked);
  if (refused) throw new CapacityError(refused);
  if (ask.asked === undefined) dep[ask.field] = fit.maxContext;
}
