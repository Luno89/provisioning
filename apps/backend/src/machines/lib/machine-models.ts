import {
  DEFAULT_MODEL_CACHES,
  modelSourceOf,
  validateCacheName,
  validateModelFolder,
  type DownloadedModel,
  type MachineModelsList,
  type ModelRemoveAnswer,
  type ModelsListAnswer,
  type ModelSource,
  type ModelUsage,
} from '@koala/engine-core/downloaded-models';
import { computeModelFolderName } from '../../models/lib/model-folder-name.js';
import type { DeploymentMetadata } from '../../platform/index.js';
import { appsOn, machineClusterId } from './machine-clusters.js';

export interface DeploymentModelRef {
  cache: string;
  folder: string;
  model: string;
  revision?: string | undefined;
  file?: string | undefined;
}

export interface ModelDeploymentFields {
  appType?: string | undefined;
  vllmModel?: unknown;
  vllmRevision?: unknown;
  vllmCachePvc?: unknown;
  tabbyModel?: unknown;
  tabbyRevision?: unknown;
  tabbyCachePvc?: unknown;
  radianceModel?: unknown;
  radianceFile?: unknown;
  radianceCachePvc?: unknown;
}

const DEFAULT_CACHE_SET = new Set<string>(DEFAULT_MODEL_CACHES);

const cacheFolderOf = (custom: unknown, fallback: string): string =>
  (typeof custom === 'string' && custom.trim() ? custom.trim() : fallback);

export function deploymentModelCache(dep: ModelDeploymentFields): DeploymentModelRef | undefined {
  if (dep.appType === 'vllm' && typeof dep.vllmModel === 'string' && dep.vllmModel.trim()) {
    const model = dep.vllmModel.trim();
    const revision = typeof dep.vllmRevision === 'string' && dep.vllmRevision.trim() ? dep.vllmRevision.trim() : undefined;
    return { cache: cacheFolderOf(dep.vllmCachePvc, 'vllm-model-cache'), folder: computeModelFolderName(model, revision), model, ...(revision ? { revision } : {}) };
  }
  if (dep.appType === 'tabbyapi' && typeof dep.tabbyModel === 'string' && dep.tabbyModel.trim()) {
    const model = dep.tabbyModel.trim();
    const revision = typeof dep.tabbyRevision === 'string' && dep.tabbyRevision.trim() ? dep.tabbyRevision.trim() : undefined;
    return { cache: cacheFolderOf(dep.tabbyCachePvc, 'tabbyapi-model-cache'), folder: computeModelFolderName(model, revision), model, ...(revision ? { revision } : {}) };
  }
  if (dep.appType === 'radiance' && typeof dep.radianceModel === 'string' && dep.radianceModel.trim()) {
    const model = dep.radianceModel.trim();
    const file = typeof dep.radianceFile === 'string' && dep.radianceFile.trim() ? dep.radianceFile.trim() : undefined;
    return { cache: cacheFolderOf(dep.radianceCachePvc, 'radiance-model-cache'), folder: computeModelFolderName(model, undefined, file), model, ...(file ? { file } : {}) };
  }
  return undefined;
}

export function extraCachesOnMachine(deployments: readonly DeploymentMetadata[], deviceId: string): string[] {
  const caches = new Set<string>();
  for (const dep of appsOn(deployments, machineClusterId(deviceId))) {
    const ref = deploymentModelCache(dep);
    if (ref && !DEFAULT_CACHE_SET.has(ref.cache) && !validateCacheName(ref.cache)) {
      caches.add(ref.cache);
    }
  }
  return [...caches];
}

export function appsUsingModel(
  deployments: readonly DeploymentMetadata[],
  deviceId: string,
  cache: string,
  folder: string,
  excludingDeploymentId?: string,
): ModelUsage[] {
  const usage: ModelUsage[] = [];
  for (const dep of appsOn(deployments, machineClusterId(deviceId))) {
    if (excludingDeploymentId && dep.id === excludingDeploymentId) continue;
    const ref = deploymentModelCache(dep);
    if (!ref || ref.cache !== cache || ref.folder !== folder) continue;
    usage.push({
      id: dep.id,
      name: dep.name,
      ...(dep.appType ? { appType: dep.appType } : {}),
      model: ref.model,
    });
  }
  return usage;
}

function sourceHeld({ cache, folder, source }: DownloadedModel, deployments: readonly DeploymentMetadata[], deviceId: string): ModelSource | undefined {
  if (source && computeModelFolderName(source.repo, source.revision, source.file) === folder) return source;
  for (const dep of deployments) {
    if (dep.clusterId !== machineClusterId(deviceId)) continue;
    const ref = deploymentModelCache(dep);
    if (ref?.cache === cache && ref.folder === folder) {
      return { repo: ref.model, ...(ref.revision ? { revision: ref.revision } : {}), ...(ref.file ? { file: ref.file } : {}) };
    }
  }
  return undefined;
}

export function annotateDownloadedModels(
  models: readonly DownloadedModel[],
  deployments: readonly DeploymentMetadata[],
  deviceId: string,
): MachineModelsList {
  const annotated = models.map((listed) => {
    const { source: _written, ...model } = listed;
    const source = sourceHeld(listed, deployments, deviceId);
    return {
      ...model,
      ...(source ? { source } : {}),
      usedBy: appsUsingModel(deployments, deviceId, model.cache, model.folder),
    };
  });
  const totalBytes = annotated.reduce((sum, model) => sum + model.sizeBytes, 0);
  return { models: annotated, totalBytes };
}

function validDownloadedModel(raw: unknown): DownloadedModel | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const entry = raw as Partial<Record<keyof DownloadedModel, unknown>>;
  if (validateCacheName(entry.cache) || validateModelFolder(entry.folder)) return undefined;
  if (typeof entry.sizeBytes !== 'number' || !Number.isFinite(entry.sizeBytes) || entry.sizeBytes < 0) return undefined;
  if (typeof entry.complete !== 'boolean') return undefined;
  const modifiedAt = typeof entry.modifiedAt === 'string' && entry.modifiedAt ? entry.modifiedAt : undefined;
  const source = modelSourceOf(entry.source);
  if (entry.source !== undefined && !source) return undefined;
  return {
    cache: entry.cache as string,
    folder: entry.folder as string,
    sizeBytes: entry.sizeBytes,
    complete: entry.complete,
    ...(modifiedAt ? { modifiedAt } : {}),
    ...(source ? { source } : {}),
  };
}

export function parsedModelsListAnswer(raw: unknown): ModelsListAnswer {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'the machine returned an unreadable list of downloaded models' };
  }
  const answer = raw as { ok?: unknown; models?: unknown; error?: unknown };
  if (answer.ok === false) {
    return { ok: false, error: typeof answer.error === 'string' && answer.error ? answer.error : 'the machine could not read its model cache' };
  }
  if (answer.ok === true && Array.isArray(answer.models)) {
    const models = answer.models.map(validDownloadedModel);
    if (models.every((entry): entry is DownloadedModel => entry !== undefined)) {
      return { ok: true, models };
    }
  }
  return { ok: false, error: 'the machine returned an unreadable list of downloaded models' };
}

export function parsedModelRemoveAnswer(raw: unknown): ModelRemoveAnswer {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'the machine returned an unreadable answer when removing the model' };
  }
  const answer = raw as { ok?: unknown; removed?: unknown; error?: unknown };
  if (answer.ok === true && answer.removed === true) return { ok: true, removed: true };
  if (answer.ok === false) {
    return { ok: false, error: typeof answer.error === 'string' && answer.error ? answer.error : 'the machine could not remove the model' };
  }
  return { ok: false, error: 'the machine returned an unreadable answer when removing the model' };
}
