import { ignore } from './failures.js';

export const MODEL_CACHE_ROOT= '/var/lib/rancher';

export const DEFAULT_MODEL_CACHES = ['vllm-model-cache', 'tabbyapi-model-cache', 'radiance-model-cache'] as const;

export const MACHINE_MODELS_LIST = 'models:list';
export const MACHINE_MODELS_REMOVE = 'models:remove';
export const MACHINE_MODELS_CHANGED = 'machine-models-changed';

const CACHE_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/i;
const MODEL_FOLDER = /^[a-z0-9][a-z0-9._-]{0,199}$/i;

export interface ModelSource {
  repo: string;
  revision?: string | undefined;
  file?: string | undefined;
}

export interface DownloadedModel {
  cache: string;
  folder: string;
  sizeBytes: number;
  complete: boolean;
  modifiedAt?: string | undefined;
  source?: ModelSource | undefined;
}

export interface ModelUsage {
  id: string;
  name: string;
  appType?: string | undefined;
  model?: string | undefined;
}

export interface MachineDownloadedModel extends DownloadedModel {
  usedBy: ModelUsage[];
}

export interface MachineModelsList {
  models: MachineDownloadedModel[];
  totalBytes: number;
}

export type ModelsListAnswer =
  | { ok: true; models: DownloadedModel[] }
  | { ok: false; error: string };

export type ModelRemoveAnswer =
  | { ok: true; removed: true }
  | { ok: false; error: string };

export function modelSourceOf(raw: unknown): ModelSource | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { repo, revision, file } = raw as Partial<Record<keyof ModelSource, unknown>>;
  if (typeof repo !== 'string' || !repo) return undefined;
  if (revision !== undefined && typeof revision !== 'string') return undefined;
  if (file !== undefined && typeof file !== 'string') return undefined;
  return { repo, ...(revision ? { revision } : {}), ...(file ? { file } : {}) };
}

export function modelSourceIn(marker: string): ModelSource | undefined {
  try {
    return modelSourceOf(JSON.parse(marker));
  } catch (err) {
    return ignore('a marker that names no model is one written before downloads recorded theirs, and the page says the weights are unnamed')(err);
  }
}

export function validateCacheName(cache: unknown): string | undefined {
  if (typeof cache !== 'string' || !CACHE_NAME.test(cache) || cache.includes('..') || cache.toLowerCase() === 'k3s') {
    return 'a model cache must be a folder name of letters, digits, dots, dashes and underscores under the cache root';
  }
  return undefined;
}

export function validateModelFolder(folder: unknown): string | undefined {
  if (
    typeof folder !== 'string'
    || !MODEL_FOLDER.test(folder)
    || folder.includes('..')
    || folder.endsWith('.complete')
    || folder.endsWith('.listing')
  ) {
    return 'a downloaded model folder must be a single safe folder name inside the model cache';
  }
  return undefined;
}
