import type { CacheOwner } from '@koala/engine-core';
import type { AppJobAction, AppJobAsk, ClusterMetadata, DeploymentMetadata } from '../../platform/index.js';
import { destroyAppArgs } from '../lib/app-destroy.js';
import { resolveAppSettingsDefaults } from '../lib/app-schemas.js';
import { resolveCrawl4aiDefaults, resolveHermesDefaults, resolveNextcloudDefaults, resolveOdooDefaults, resolveRadianceDefaults, resolveSearxngDefaults, resolveTabbyDefaults, resolveWordPressDefaults } from '../lib/app-env.js';
import type { HandOver } from '../lib/cluster-places.js';
import { appSettingsOf } from '../lib/deploy-request.js';
import { resolveImmichDefaults } from '../lib/immich-ml.js';
import { AppStackUnknown, appStackOf } from '../lib/deployment-id.js';
import { modelDownloadImageOf, modelImageOf, type ModelApp } from '../lib/model-images.js';
import { resolveRadianceCacheHostPath, resolveTabbyCacheHostPath, resolveVllmCacheHostPath } from '../../models/index.js';

export function servingArgsOf(
  dep: Pick<DeploymentMetadata, 'appType' | 'tabbyCachePvc' | 'vllmCachePvc' | 'radianceCachePvc' | 'strategy' | 'gpuResource'> & ModelApp,
  cluster?: Pick<ClusterMetadata, 'cacheOwner'> | undefined,
): {
  modelCacheHostPath?: string;
  modelCacheOwner?: CacheOwner;
  modelImage?: string;
  downloadImage?: string;
  gpuResource?: string;
  strategy: string;
} {
  const modelImage = modelImageOf(dep);
  const downloadImage = dep.appType === 'radiance' ? modelDownloadImageOf(dep) : undefined;
  const modelCacheHostPath = dep.appType === 'tabbyapi'
    ? resolveTabbyCacheHostPath(dep.tabbyCachePvc)
    : dep.appType === 'vllm'
      ? resolveVllmCacheHostPath(dep.vllmCachePvc)
      : dep.appType === 'radiance'
        ? resolveRadianceCacheHostPath(dep.radianceCachePvc)
        : undefined;
  return {
    ...(modelCacheHostPath ? { modelCacheHostPath } : {}),
    ...(modelCacheHostPath && cluster?.cacheOwner ? { modelCacheOwner: cluster.cacheOwner } : {}),
    ...(modelImage ? { modelImage } : {}),
    ...(downloadImage ? { downloadImage } : {}),
    ...(dep.gpuResource ? { gpuResource: dep.gpuResource } : {}),
    strategy: dep.strategy || 'helm',
  };
}

export function resolveOpenaiApiBaseUrl(dep: DeploymentMetadata, allDeployments: DeploymentMetadata[]): string | undefined {
  const targetId = dep.appType === 'hermes' ? dep.hermesTargetId : (dep.appType === 'openwebui' ? dep.openWebuiTargetId : undefined);
  if (!targetId) return undefined;
  const target = allDeployments.find((d) => d.id === targetId);
  if (!target) return undefined;
  if (target.clusterId !== dep.clusterId) {
    console.warn(`[deploy] Open WebUI deployment "${dep.name}" targets "${target.name}" on a different cluster — skipping OPENAI_API_BASE_URL, it must be configured manually.`);
    return undefined;
  }
  if (target.appType !== 'vllm' && target.appType !== 'tabbyapi' && target.appType !== 'radiance') return undefined;
  const sanitize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const targetNs = sanitize(target.name);
  return target.appType === 'tabbyapi'
    ? `http://${targetNs}-tabbyapi.${targetNs}.svc.cluster.local:5000/v1`
    : target.appType === 'radiance'
      ? `http://${targetNs}-radiance.${targetNs}.svc.cluster.local:8000/v1`
      : `http://${targetNs}-vllm.${targetNs}.svc.cluster.local:8000/v1`;
}

const appTypeOf = (dep: Pick<DeploymentMetadata, 'name' | 'appType'>): string => {
  if (!dep.appType) throw new AppStackUnknown(`${dep.name} records no app type, so Koala cannot tell how to apply it again`);
  return dep.appType;
};

export const withSettingDefaults = (dep: DeploymentMetadata): DeploymentMetadata =>
  resolveAppSettingsDefaults(resolveImmichDefaults(resolveHermesDefaults(resolveOdooDefaults(resolveNextcloudDefaults(resolveWordPressDefaults(resolveSearxngDefaults(resolveCrawl4aiDefaults(resolveRadianceDefaults(resolveTabbyDefaults(dep))))))))));

export interface JobPlace {
  handed: HandOver;
  cluster: ClusterMetadata | undefined;
  all: DeploymentMetadata[];
}

export function appJobArgs(given: DeploymentMetadata, ask: AppJobAsk, place: JobPlace): Record<string, unknown> {
  const action: AppJobAction = ask.action;
  if (action === 'app-destroy') return { ...destroyAppArgs(given, place.cluster, ask.logPath, place.handed) };
  const dep = action === 'app-deploy' ? given : withSettingDefaults(given);
  const openaiApiBaseUrl = resolveOpenaiApiBaseUrl(dep, place.all);
  const immichMl = dep.immichMl ? { immichMlDevice: dep.immichMl.device } : {};
  if (action === 'app-sync-config' || action === 'app-resize') {
    const sizes = action === 'app-resize' ? { storage: { ...dep.storage, ...ask.newStorage }, growing: ask.newStorage ?? {} } : { storage: dep.storage || {} };
    return {
      name: dep.name, namespace: dep.namespace, ...place.handed, ...appStackOf(dep, place.cluster), ...servingArgsOf(dep, place.cluster), appType: appTypeOf(dep),
      webRepo: dep.webRepo, webTag: dep.webTag, dbRepo: dep.dbRepo, dbTag: dep.dbTag, ...sizes, logFile: ask.logPath,
      ...appSettingsOf(dep), deploymentRecordId: dep.id, ...(openaiApiBaseUrl ? { openaiApiBaseUrl } : {}), ...immichMl,
    };
  }
  const stack = appStackOf(dep, place.cluster);
  return {
    name: dep.name, namespace: dep.namespace, ...place.handed, clusterName: stack.clusterName, ...servingArgsOf(dep, place.cluster), appType: appTypeOf(dep),
    modules: dep.modules || [], odooRepo: dep.webRepo || '', odooTag: dep.webTag || '', dbRepo: dep.dbRepo || '', dbTag: dep.dbTag || '',
    storage: dep.storage || {},
    logFile: ask.logPath, deploymentId: stack.deploymentId, deploymentRecordId: dep.id, ...appSettingsOf(dep), ...(openaiApiBaseUrl ? { openaiApiBaseUrl } : {}), ...immichMl,
  };
}
