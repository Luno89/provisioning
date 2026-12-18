import { listAt, recordAt, type JsonRecord } from '../../platform/lib/json-shapes.js';
import type { DeploymentMetadata } from '../../platform/index.js';

const KiB = 1024;
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

export type ModelServer = 'vllm' | 'tabbyapi' | 'radiance';

export type CacheMode = Exclude<DeploymentMetadata['tabbyCacheMode'], undefined>;

const CACHE_BYTES: Record<CacheMode, { bytes: number; label: string }> = {
  FP16: { bytes: 2, label: '16-bit' },
  Q8: { bytes: 1, label: '8-bit' },
  Q6: { bytes: 0.75, label: '6-bit' },
  Q4: { bytes: 0.5, label: '4-bit' },
};

export const MODEL_SERVERS: Record<ModelServer, { label: string; reservedBytesPerGpu: number; reserveSaid?: string }> = {
  vllm: { label: 'vLLM', reservedBytesPerGpu: 4 * GiB },
  tabbyapi: { label: 'TabbyAPI', reservedBytesPerGpu: 1.5 * GiB },
  radiance: { label: 'Radiance', reservedBytesPerGpu: 2 * GiB, reserveSaid: ' (Koala\'s estimate; Radiance has not been measured)' },
};

export type RadianceKvCacheDtype = Exclude<DeploymentMetadata['radianceKvCacheDtype'], undefined>;

export const VLLM_GPU_MEMORY_UTILIZATION = 0.9;

const CONTEXT_STEP = 1024;

const PER_TOKEN_LAYERS = new Set(['full_attention', 'sliding_attention', 'chunked_attention']);
const STATE_LAYERS = new Set(['linear_attention', 'mamba', 'conv']);
const CONTEXT_KEYS = ['max_position_embeddings', 'n_positions', 'max_seq_len', 'seq_length', 'max_sequence_length'];

export interface ModelShape {
  layers: number;
  cachedLayers: number;
  elementsPerTokenPerLayer: number;
  cacheHeadsPerLayer: number;
  maxContext: number;
}

export type ServerSettings =
  | { server: 'vllm'; gpuMemoryUtilization: number; dtype?: string | undefined }
  | { server: 'tabbyapi'; cacheMode: CacheMode }
  | { server: 'radiance'; kvCacheDtype: RadianceKvCacheDtype };

export interface GpuShare {
  model: string;
  memoryBytes: number;
  count: number;
}

export interface ContextFitInput {
  gpus: GpuShare;
  weightBytes: number;
  shape: ModelShape;
  settings: ServerSettings;
}

export type ContextFit = { fits: true; maxContext: number; reason: string } | { fits: true; noContext: true; reason: string } | { fits: false; reason: string };

const positive = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

export function modelShapeOf(served: JsonRecord, source: string): ModelShape | { problem: string } {
  const config = served.text_config ? { ...served, ...recordAt(served.text_config) } : served;
  let layers: number;
  let cachedLayers: number;
  if (Array.isArray(config.layer_types)) {
    const types = listAt(config, 'layer_types').map(String);
    const unknown = types.find((type) => !PER_TOKEN_LAYERS.has(type) && !STATE_LAYERS.has(type));
    if (unknown) return { problem: `its ${source} names the layer type ${unknown}, whose cache Koala does not know` };
    layers = types.length;
    cachedLayers = types.filter((type) => PER_TOKEN_LAYERS.has(type)).length;
  } else {
    const counted = positive(config.num_hidden_layers);
    if (counted === undefined) return { problem: `its ${source} says neither num_hidden_layers nor layer_types` };
    layers = counted;
    cachedLayers = counted;
  }

  let elementsPerTokenPerLayer: number;
  let cacheHeadsPerLayer: number;
  const latentRank = positive(config.kv_lora_rank);
  if (latentRank !== undefined) {
    elementsPerTokenPerLayer = latentRank + (positive(config.qk_rope_head_dim) ?? 0);
    cacheHeadsPerLayer = 1;
  } else {
    const attentionHeads = positive(config.num_attention_heads);
    const kvHeads = positive(config.num_key_value_heads) ?? attentionHeads;
    if (kvHeads === undefined) return { problem: `its ${source} says neither num_key_value_heads nor num_attention_heads` };
    const hiddenSize = positive(config.hidden_size);
    const headDim = positive(config.head_dim) ?? (hiddenSize !== undefined && attentionHeads !== undefined ? hiddenSize / attentionHeads : undefined);
    if (headDim === undefined) return { problem: `its ${source} says neither head_dim nor hidden_size` };
    elementsPerTokenPerLayer = 2 * kvHeads * headDim;
    cacheHeadsPerLayer = kvHeads;
  }

  const lengths = CONTEXT_KEYS.map((key) => positive(config[key])).filter((length): length is number => length !== undefined);
  if (lengths.length === 0) return { problem: `its ${source} says no max_position_embeddings` };
  return { layers, cachedLayers, elementsPerTokenPerLayer, cacheHeadsPerLayer, maxContext: Math.min(...lengths) };
}

const size = (bytes: number): string => (bytes >= GiB ? `${(bytes / GiB).toFixed(1)} GiB` : `${(bytes / MiB).toFixed(1)} MiB`);

const perToken = (bytes: number): string => (bytes >= MiB ? `${(bytes / MiB).toFixed(1)} MiB` : `${Math.round(bytes / KiB)} KiB`);

const thousands = (tokens: number): string => `${Math.floor(tokens / CONTEXT_STEP)}k`;

const RADIANCE_SCALE_BYTES_PER_HEAD = 4;

function cacheOf(settings: ServerSettings): { bytes: number; label: string } {
  if (settings.server === 'tabbyapi') return CACHE_BYTES[settings.cacheMode];
  if (settings.server === 'radiance') return settings.kvCacheDtype === 'i8' ? CACHE_BYTES.Q8 : CACHE_BYTES.FP16;
  return settings.dtype === 'float32' ? { bytes: 4, label: '32-bit' } : CACHE_BYTES.FP16;
}

const INSTEAD = 'Pick a smaller quantisation of the model, or more GPUs.';

const cardsSaid = (gpus: GpuShare): string => `on ${gpus.count} × ${gpus.model} with ${size(gpus.memoryBytes)}${gpus.count > 1 ? ' each' : ''}, `;

const heldSaid = (server: ModelServer, weightBytes: number, reserved: number): string =>
  `${size(weightBytes)} of weights and the ${size(reserved)} ${MODEL_SERVERS[server].label} keeps for itself${MODEL_SERVERS[server].reserveSaid ?? ''}`;

export function wholeModelFit({ gpus, weightBytes, server, does }: { gpus: GpuShare; weightBytes: number; server: ModelServer; does: string }): ContextFit {
  const reserved = MODEL_SERVERS[server].reservedBytesPerGpu * gpus.count;
  const free = gpus.memoryBytes * gpus.count - weightBytes - reserved;
  const held = heldSaid(server, weightBytes, reserved);
  if (free <= 0) return { fits: false, reason: `The model does not fit: ${cardsSaid(gpus)}${held} need ${size(weightBytes + reserved)}. ${INSTEAD}` };
  return { fits: true, noContext: true, reason: `The model fits: ${cardsSaid(gpus)}${held} leave ${size(free)}. It does ${does}, not chat, so it has no context to plan.` };
}

export function largestContext({ gpus, weightBytes, shape, settings }: ContextFitInput): ContextFit {
  const server = MODEL_SERVERS[settings.server];
  const cache = cacheOf(settings);
  const share = settings.server === 'vllm' ? settings.gpuMemoryUtilization : 1;
  const usable = gpus.memoryBytes * share * gpus.count;
  const reserved = server.reservedBytesPerGpu * gpus.count;
  const free = usable - weightBytes - reserved;
  const scaleBytes = settings.server === 'radiance' && settings.kvCacheDtype === 'i8' ? shape.cacheHeadsPerLayer * RADIANCE_SCALE_BYTES_PER_HEAD : 0;
  const tokenBytes = shape.cachedLayers * (shape.elementsPerTokenPerLayer * cache.bytes + scaleBytes);
  const room = free > 0 ? Math.floor(free / tokenBytes) : 0;

  const cards = cardsSaid(gpus)
    + (settings.server === 'vllm' ? `${server.label} may use ${size(usable)} (${Math.round(share * 100)}%), and ` : '');
  const held = heldSaid(settings.server, weightBytes, reserved);

  if (free <= 0) return { fits: false, reason: `The model does not fit: ${cards}${held} need ${size(weightBytes + reserved)}. ${INSTEAD}` };
  if (room < CONTEXT_STEP) {
    return { fits: false, reason: `The model does not fit: ${cards}${held} leave ${size(free)}, room for ${room} tokens of context at ${perToken(tokenBytes)} a token. ${INSTEAD}` };
  }
  const left = `${held} leave ${size(free)} for its ${cache.label} cache, ${perToken(tokenBytes)} a token`;
  if (room >= shape.maxContext) {
    return { fits: true, maxContext: shape.maxContext, reason: `The model's own maximum, ${thousands(shape.maxContext)} tokens of context, fits: ${cards}${left}, room for ${thousands(room)}.` };
  }
  const maxContext = Math.floor(room / CONTEXT_STEP) * CONTEXT_STEP;
  return { fits: true, maxContext, reason: `${thousands(maxContext)} tokens of context fit: ${cards}${left}.` };
}

export function contextAskRefusal(fit: { maxContext: number; reason: string }, asked: number | undefined): string | undefined {
  if (asked === undefined || asked <= fit.maxContext) return undefined;
  return `You asked for ${asked} tokens of context, and at most ${fit.maxContext} fit. ${fit.reason}`;
}
