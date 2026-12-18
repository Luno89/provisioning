import { describe, expect, it } from 'vitest';
import { gpuVendorsOf } from '../../apps/backend/src/infrastructure/lib/cluster-gpus.js';
import { SHARED_MODEL, sharedModelState } from './shared-model.js';

const up = { id: 'd-1', name: SHARED_MODEL.name, status: 'running' };

describe('the shared model the live suites that need a model run on', () => {
  it('is Radiance serving MiniCPM5 2B\'s .rad file, provisioned by the model suite', () => {
    expect(SHARED_MODEL).toMatchObject({ app: 'Radiance', appType: 'radiance', model: 'StillDeadcode/minicpm5-2b-iq8r', file: 'minicpm5-2b-iq8r.rad', gpus: 1, provisionedBy: 'test:model-live' });
  });

  it('asks for the GPUs of the vendor Radiance runs on', () => {
    expect(gpuVendorsOf(SHARED_MODEL.appType)).toEqual([SHARED_MODEL.gpuVendor]);
  });

  it('is ready when its deployment runs and is the Koala\'s default model', () => {
    expect(sharedModelState([up, { id: 'd-2', name: 'other', status: 'running' }], 'd-1')).toEqual({ ready: true, id: 'd-1' });
  });

  it('says why it is not ready, and which suite provisions it', () => {
    const provision = 'npm run test:model-live provisions it';
    expect(sharedModelState([], null)).toEqual({ ready: false, why: `this Koala has no ${SHARED_MODEL.name} (Radiance serving ${SHARED_MODEL.model}): ${provision}` });
    expect(sharedModelState([{ ...up, status: 'failed' }], 'd-1')).toEqual({ ready: false, why: `${SHARED_MODEL.name} is failed, not running: ${provision}` });
    expect(sharedModelState([up], 'd-9')).toEqual({ ready: false, why: `${SHARED_MODEL.name} runs but the default model is d-9: ${provision}` });
  });
});
