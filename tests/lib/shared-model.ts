export const SHARED_MODEL = {
  app: 'Radiance',
  appType: 'radiance',
  name: 'shared-model',
  model: 'StillDeadcode/minicpm5-2b-iq8r',
  file: 'minicpm5-2b-iq8r.rad',
  gpus: 1,
  gpuVendor: 'amd',
  provisionedBy: 'test:model-live',
} as const;

export interface SharedModelListing { id: string; name: string; status: string }

export type SharedModelState = { ready: true; id: string } | { ready: false; why: string };

export function sharedModelState(deployments: readonly SharedModelListing[], defaultModelId: string | null): SharedModelState {
  const provision = `npm run ${SHARED_MODEL.provisionedBy} provisions it`;
  const found = deployments.find((deployment) => deployment.name === SHARED_MODEL.name);
  if (!found) return { ready: false, why: `this Koala has no ${SHARED_MODEL.name} (${SHARED_MODEL.app} serving ${SHARED_MODEL.model}): ${provision}` };
  if (found.status !== 'running') return { ready: false, why: `${SHARED_MODEL.name} is ${found.status}, not running: ${provision}` };
  if (defaultModelId !== found.id) return { ready: false, why: `${SHARED_MODEL.name} runs but the default model is ${defaultModelId ?? 'none'}: ${provision}` };
  return { ready: true, id: found.id };
}
