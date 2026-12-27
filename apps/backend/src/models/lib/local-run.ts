import type { DownloadedModel } from '@koala/engine-core/downloaded-models';
import { computeModelFolderName } from './model-folder-name.js';

export type LocalGpuVendor = 'nvidia' | 'amd';
export type LocalEngine = 'vllm' | 'tabbyapi' | 'radiance';
export type WeightsFormat = 'safetensors' | 'exl3' | 'rad';

export interface LocalCandidate {
  repo: string;
  revision?: string | undefined;
  file?: string | undefined;
  engine: LocalEngine;
  format: WeightsFormat;
  downloads?: number | undefined;
  likes?: number | undefined;
  pipeline?: string | undefined;
  onMachine?: boolean | undefined;
  sizeBytes?: number | undefined;
}

export interface UnnamedWeights {
  folder: string;
  engine: LocalEngine;
  sizeBytes: number;
}

export interface LocalSearchAnswer {
  candidates: LocalCandidate[];
  unnamed: UnnamedWeights[];
  machineUnread?: string | undefined;
  unsearched: { engine: LocalEngine; problem: string }[];
}

interface SourceResult {
  id: string;
  revision?: string | undefined;
  file?: string | undefined;
  downloads?: number | undefined;
  likes?: number | undefined;
  pipeline?: string | undefined;
  sizeBytes?: number | undefined;
}

export interface LocalSource {
  format: WeightsFormat;
  engine: LocalEngine;
  results: readonly SourceResult[];
  onMachine?: boolean | undefined;
}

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

const ENGINE_OF_CACHE: Record<string, { engine: LocalEngine; format: WeightsFormat }> = {
  'vllm-model-cache': { engine: 'vllm', format: 'safetensors' },
  'tabbyapi-model-cache': { engine: 'tabbyapi', format: 'exl3' },
  'radiance-model-cache': { engine: 'radiance', format: 'rad' },
};

export function localModelsSource(
  models: readonly DownloadedModel[],
  vendor: LocalGpuVendor,
  query: string,
  catalogue: readonly LocalSource[],
): { sources: LocalSource[]; unnamed: UnnamedWeights[] } {
  const wanted = computeModelFolderName(query);
  const byEngine = new Map<LocalEngine, { format: WeightsFormat; results: SourceResult[] }>();
  const unnamed: UnnamedWeights[] = [];
  for (const { cache, folder, sizeBytes, complete, source } of models) {
    const known = ENGINE_OF_CACHE[cache];
    if (!known || !complete || 'problem' in chooseEngine(vendor, known.format)) continue;
    const listed = catalogue
      .filter(({ engine }) => engine === known.engine)
      .flatMap(({ results }) => results)
      .find(({ id }) => computeModelFolderName(id) === folder);
    if (!listed && !folder.includes(wanted)) continue;
    const named = source ?? (listed ? { repo: listed.id } : undefined);
    if (!named) {
      unnamed.push({ folder, engine: known.engine, sizeBytes });
      continue;
    }
    const { repo: id, ...variant } = named;
    const kept = byEngine.get(known.engine) ?? { format: known.format, results: [] };
    kept.results.push({ id, ...variant, sizeBytes });
    byEngine.set(known.engine, kept);
  }
  return { sources: [...byEngine.entries()].map(([engine, { format, results }]) => ({ format, engine, results, onMachine: true })), unnamed };
}

export function mergeLocalCandidates(sources: readonly LocalSource[]): LocalCandidate[] {
  const seen = new Set<string>();
  const merged: LocalCandidate[] = [];
  for (const source of sources) {
    for (const { id: repo, ...result } of source.results) {
      const key = computeModelFolderName(repo, result.revision, result.file);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ repo, ...result, engine: source.engine, format: source.format, ...(source.onMachine ? { onMachine: true } : {}) });
    }
  }
  return merged;
}
