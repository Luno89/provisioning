import type { DeploymentMetadata } from '../../platform/index.js';

export function resolveImmichDefaults(dep: DeploymentMetadata): DeploymentMetadata {
  if (dep.appType !== 'immich') return dep;
  return { ...dep, immichGpu: dep.immichGpu ?? 'none' };
}
