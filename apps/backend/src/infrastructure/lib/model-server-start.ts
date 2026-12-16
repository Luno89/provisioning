import type { LoadProgressShown, ModelStartup, StartupPhase } from '../../platform/index.js';
import { isRecord } from '../../platform/lib/json-shapes.js';

export const MODEL_SERVERS: ReadonlySet<string> = new Set(['vllm', 'tabbyapi', 'radiance']);

const SAID: readonly [Exclude<StartupPhase, 'downloading'>, RegExp][] = [
  ['loading-weights', /Starting to load model|Loading weights|Loading safetensors checkpoint shards|Loading model/],
  ['compiling', /torch\.compile|Dynamo bytecode transform|Compiling a graph/],
  ['warming-up', /Capturing CUDA graph|Capturing cudagraph|determine_available_memory|profile_cudagraph_memory|Memory profiling|KV cache|init engine/],
  ['ready', /Application startup complete|Uvicorn running on|Serving .+ API on http/],
];

const WORDS: Record<StartupPhase, string> = {
  downloading: 'downloading its model',
  'loading-weights': 'loading its weights',
  compiling: 'compiling',
  'warming-up': 'warming up',
  ready: 'ready',
};

export const phaseWords = (phase: StartupPhase | undefined): string => (phase ? WORDS[phase] : 'starting');

export function loadProgressWords(load: LoadProgressShown): string {
  if (load.phase === 'preparing') return 'preparing its weights';
  if (load.phase === 'starting') return 'warming up';
  if (load.totalBytes !== undefined && load.totalBytes > 0) {
    const read = ((load.readBytes ?? 0) / 1e9).toFixed(1);
    const total = (load.totalBytes / 1e9).toFixed(1);
    return `loading its weights (${read} GB of ${total} GB)`;
  }
  return WORDS['loading-weights'];
}

const nonNegative = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);

function radianceEntries(body: unknown): Record<string, unknown>[] {
  if (!isRecord(body)) return [];
  if (Array.isArray(body.data)) return body.data.filter(isRecord);
  if (Array.isArray(body.models)) return body.models.filter(isRecord);
  if (isRecord(body.models)) return Object.values(body.models).filter(isRecord);
  return [];
}

export function radianceLoadProgress(body: unknown): ModelStartup | undefined {
  const entries = radianceEntries(body);
  for (const entry of entries) {
    const progress = isRecord(entry.load_progress) ? entry.load_progress : undefined;
    if (!progress) continue;
    const rawPhase = progress.phase;
    if (rawPhase === 'preparing') return { phase: 'loading-weights', load: { phase: 'preparing' } };
    if (rawPhase === 'reading') {
      const readBytes = nonNegative(progress.read_bytes);
      const totalBytes = nonNegative(progress.total_bytes);
      return {
        phase: 'loading-weights',
        load: { phase: 'reading', ...(readBytes !== undefined ? { readBytes } : {}), ...(totalBytes !== undefined ? { totalBytes } : {}) },
      };
    }
    if (rawPhase === 'starting') return { phase: 'warming-up', load: { phase: 'starting' } };
  }
  const ready = entries.some((entry) => entry.status === 'ready' || entry.status === 'loaded' || (entry.status === undefined && typeof entry.id === 'string' && (typeof entry.max_model_len === 'number' || typeof entry.context_length === 'number')));
  return ready ? { phase: 'ready' } : undefined;
}

export function serverPhase(log: string): StartupPhase | undefined {
  let reached = -1;
  for (const line of log.split('\n')) {
    const at = SAID.findIndex(([, said]) => said.test(line));
    if (at > reached) reached = at;
  }
  return SAID[reached]?.[0];
}

export interface ServerCrash {
  kind: string;
  said: string;
  phase?: StartupPhase | undefined;
  line: string;
}

const OUT_OF_MEMORY = /OutOfMemoryError|hipErrorOutOfMemory|out of memory/i;
const ERROR_LINE = /^(?:[\w]+\.)*(\w+(?:Error|Exception)):/;
const RADIANCE_ERROR = /^(?:error|fatal|panic(?:ked)?)(?:\s*[:[]|\s+at\b)/i;

export function serverCrash(log: string): ServerCrash | undefined {
  const said = log.split('\n').map((line) => line.trim()).filter(Boolean);
  const phase = serverPhase(log);
  const withPhase = phase ? { phase } : {};
  const memory = said.findLast((line) => OUT_OF_MEMORY.test(line) && (ERROR_LINE.test(line) || RADIANCE_ERROR.test(line)));
  if (memory) return { kind: 'out-of-gpu-memory', said: 'ran out of GPU memory', ...withPhase, line: memory };
  const error = said.findLast((line) => ERROR_LINE.test(line));
  const kind = error ? ERROR_LINE.exec(error)?.[1] : undefined;
  if (error && kind) return { kind, said: `stopped with ${kind}`, ...withPhase, line: error };
  const serverError = said.findLast((line) => RADIANCE_ERROR.test(line));
  return serverError ? { kind: 'server-error', said: 'stopped with an error', ...withPhase, line: serverError } : undefined;
}

export function neverRecovers(crashes: Readonly<Record<string, ServerCrash>>): string | undefined {
  const seen = new Map<string, ServerCrash[]>();
  for (const crash of Object.values(crashes)) {
    const way = `${crash.kind}|${crash.phase ?? ''}`;
    seen.set(way, [...(seen.get(way) ?? []), crash]);
  }
  const twice = [...seen.values()].find((same) => same.length >= 2)?.at(-1);
  return twice ? `the model server ${twice.said} while ${phaseWords(twice.phase)}, the same way twice, so it will not start as it is set up\n${twice.line}` : undefined;
}

interface Owned { kind?: string; metadata?: { name?: string; ownerReferences?: { kind?: string; name?: string }[] } }

const ownerOf = (item: Owned | undefined, kind: string): string | undefined => item?.metadata?.ownerReferences?.find((owner) => owner.kind === kind)?.name;

export function deploymentsOfPods(items: readonly unknown[], pods: readonly string[]): string[] {
  const listed = items as Owned[];
  const named = (kind: string, name: string | undefined) => listed.find((item) => item.kind === kind && item.metadata?.name === name);
  const owners = pods.map((pod) => ownerOf(named('ReplicaSet', ownerOf(named('Pod', pod), 'ReplicaSet')), 'Deployment'));
  return [...new Set(owners.filter((owner): owner is string => owner !== undefined))];
}

export const STOPPED_SO = 'Koala stopped it so it no longer holds the GPU: change its settings and deploy it again';

interface EventLike { kind?: string; reason?: string; message?: string; involvedObject?: { name?: string } }

export function withoutStartingProbes(items: readonly unknown[], pod: string): unknown[] {
  return items.filter((item) => {
    const event = item as EventLike;
    return !(event.kind === 'Event' && event.reason === 'Unhealthy' && event.involvedObject?.name === pod && /probe failed/i.test(event.message ?? ''));
  });
}
