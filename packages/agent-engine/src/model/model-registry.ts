export type ModelKind = 'vllm' | 'tabbyapi' | 'radiance';

export type ModelSource = 'deployment' | 'endpoint';

export interface ModelProvider {
  id: string;
  name: string;
  source: ModelSource;
  kind?: ModelKind | undefined;
  model: string;
  sourceLabel?: string | undefined;

  clusterId?: string | undefined;
  namespace?: string | undefined;
  service?: string | undefined;
  port?: number | undefined;
  gpuCount?: number | undefined;
  contextTokens?: number | undefined;

  baseUrl?: string | undefined;
  isMesh?: boolean | undefined;
  hasApiKey?: boolean | undefined;
  pricing?: { promptPerMTok: number; completionPerMTok: number } | undefined;
  intelligence?: number | undefined;
}
