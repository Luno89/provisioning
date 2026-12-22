import { computeModelFolderName } from './model-folder-name.js';

export type LocalGpuVendor = 'nvidia' | 'amd';
export type LocalEngine = 'vllm' | 'tabbyapi' | 'radiance';
export type WeightsFormat = 'safetensors' | 'exl3' | 'rad';

export interface LocalCandidate {
  repo: string;
  engine: LocalEngine;
  format: WeightsFormat;
  downloads?: number | undefined;
  likes?: number | undefined;
  pipeline?: string | undefined;
  /** Weights already on the picked machine: the run starts without a download. */
  onMachine?: boolean | undefined;
  sizeBytes?: number | undefined;
}

/** A folder of weights a machine keeps, as its agent reports it. */
export interface LocalMachineModel {
  cache: string;
  folder: string;
  sizeBytes: number;
  complete: boolean;
}

interface SourceResult {
  id: string;
  downloads?: number | undefined;
  likes?: number | undefined;
  pipeline?: string | undefined;
  sizeBytes?: number | undefined;
}

export interface LocalSource {
  format: WeightsFormat;
  engine: LocalEngine;
  results: readonly SourceResult[];
  /** Every result is already on a machine, so none of them needs a download. */
  onMachine?: boolean | undefined;
}

/**
 * The engine is a fact about the weights and the GPU, never a choice the person makes first.
 * Radiance serves only .rad weights and only on AMD; TabbyAPI serves only EXL3 and only on
 * NVIDIA; vLLM serves plain weights on either. Anything else is refused with what would run.
 */
export function chooseEngine(vendor: LocalGpuVendor, format: WeightsFormat): { engine: LocalEngine } | { problem: string } {
  if (format === 'rad') {
    return vendor === 'amd'
      ? { engine: 'radiance' }
      : { problem: `.rad weights run on Radiance, which needs an AMD GPU — this machine's GPU is NVIDIA. Pick an AMD machine, or a model in plain weights.` };
  }
  if (format === 'exl3') {
    return vendor === 'nvidia'
      ? { engine: 'tabbyapi' }
      : { problem: `EXL3 weights run on TabbyAPI, which needs an NVIDIA GPU — this machine's GPU is AMD. Pick an NVIDIA machine, or a model in plain weights.` };
  }
  return { engine: 'vllm' };
}

export function localSearchSources(vendor: LocalGpuVendor): readonly { format: WeightsFormat; engine: LocalEngine }[] {
  return vendor === 'nvidia'
    ? [{ format: 'exl3', engine: 'tabbyapi' }, { format: 'safetensors', engine: 'vllm' }]
    : [{ format: 'rad', engine: 'radiance' }, { format: 'safetensors', engine: 'vllm' }];
}

/** The caches a machine keeps its weights in, and the engine each one feeds. */
const CACHE_OF_ENGINE: Record<string, { engine: LocalEngine; format: WeightsFormat }> = {
  'vllm-model-cache': { engine: 'vllm', format: 'safetensors' },
  'tabbyapi-model-cache': { engine: 'tabbyapi', format: 'exl3' },
  'radiance-model-cache': { engine: 'radiance', format: 'rad' },
};

/**
 * What the machine already keeps, as search sources: complete weights in a cache
 * this GPU can run, one source per engine. They are read from the machine itself,
 * so they answer when Hugging Face does not, and they run without a download.
 */
export function localModelsSource(models: readonly LocalMachineModel[], vendor: LocalGpuVendor, query: string): LocalSource[] {
  const wanted = query.trim().toLowerCase();
  const byEngine = new Map<LocalEngine, { format: WeightsFormat; results: { id: string; sizeBytes: number }[] }>();
  for (const model of models) {
    const known = CACHE_OF_ENGINE[model.cache];
    if (!known || !model.complete) continue;
    if (wanted && !model.folder.toLowerCase().includes(wanted)) continue;
    if ('problem' in chooseEngine(vendor, known.format)) continue;
    const kept = byEngine.get(known.engine) ?? { format: known.format, results: [] };
    kept.results.push({ id: model.folder, sizeBytes: model.sizeBytes });
    byEngine.set(known.engine, kept);
  }
  return [...byEngine.entries()].map(([engine, { format, results }]) => ({ format, engine, results, onMachine: true }));
}

export function mergeLocalCandidates(sources: readonly LocalSource[]): LocalCandidate[] {
  const seen = new Set<string>();
  const merged: LocalCandidate[] = [];
  for (const source of sources) {
    for (const result of source.results) {
      // The same weights under their catalog name and their on-disk folder are one candidate:
      // what is already on the machine wins, so it lists first and the download is never implied.
      const key = computeModelFolderName(result.id);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({
        repo: result.id,
        engine: source.engine,
        format: source.format,
        ...(result.downloads !== undefined ? { downloads: result.downloads } : {}),
        ...(result.likes !== undefined ? { likes: result.likes } : {}),
        ...(result.pipeline !== undefined ? { pipeline: result.pipeline } : {}),
        ...(result.sizeBytes !== undefined ? { sizeBytes: result.sizeBytes } : {}),
        ...(source.onMachine ? { onMachine: true } : {}),
      });
    }
  }
  return merged;
}

export function localRunPreset(run: {
  clusterId: string;
  name: string;
  repo: string;
  engine: LocalEngine;
  vendor: LocalGpuVendor;
}): Record<string, unknown> {
  const base = { appType: run.engine, strategy: 'native', clusterId: run.clusterId, name: run.name };
  if (run.engine === 'vllm') {
    return { ...base, vllmModel: run.repo, vllmGpuVendor: run.vendor, vllmGpuCount: '1', vllmToolCallingEnabled: true };
  }
  if (run.engine === 'tabbyapi') {
    return { ...base, tabbyModel: run.repo, tabbyGpuCount: '1' };
  }
  return { ...base, radianceModel: run.repo, radianceGpuCount: '1' };
}