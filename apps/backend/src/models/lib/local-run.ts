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
}

interface SourceResult {
  id: string;
  downloads?: number | undefined;
  likes?: number | undefined;
  pipeline?: string | undefined;
}

export interface LocalSource {
  format: WeightsFormat;
  engine: LocalEngine;
  results: readonly SourceResult[];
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

export function mergeLocalCandidates(sources: readonly LocalSource[]): LocalCandidate[] {
  const seen = new Set<string>();
  const merged: LocalCandidate[] = [];
  for (const source of sources) {
    for (const result of source.results) {
      if (seen.has(result.id)) continue;
      seen.add(result.id);
      merged.push({
        repo: result.id,
        engine: source.engine,
        format: source.format,
        ...(result.downloads !== undefined ? { downloads: result.downloads } : {}),
        ...(result.likes !== undefined ? { likes: result.likes } : {}),
        ...(result.pipeline !== undefined ? { pipeline: result.pipeline } : {}),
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