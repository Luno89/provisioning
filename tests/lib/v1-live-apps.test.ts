import { describe, expect, it } from 'vitest';
import { destroyFailed, leftByV1Live, notFresh, v1LiveName } from './v1-live-apps.js';

const NOW = Date.UTC(2026, 11, 16, 12);
const MACHINE = 'machine-m1';
const app = (name: string, appType: string, clusterId = MACHINE) => ({ id: name, name, appType, clusterId, status: 'running' });

describe('the apps an earlier v1-live run left on this machine', () => {
  it('names each model server by the server and the moment the run began', () => {
    expect(v1LiveName('vllm', NOW)).toBe(`v1-${NOW.toString(36)}`);
    expect(v1LiveName('tabbyapi', NOW)).toBe(`v1t-${NOW.toString(36)}`);
    expect(v1LiveName('radiance', NOW)).toBe(`v1r-${NOW.toString(36)}`);
  });

  it('picks the vLLM, TabbyAPI and Radiance apps v1-live named on this machine, earlier runs and this one alike', () => {
    const earlier = app(v1LiveName('vllm', NOW - 3_600_000), 'vllm');
    const tabby = app(v1LiveName('tabbyapi', NOW - 60_000), 'tabbyapi');
    const radiance = app(v1LiveName('radiance', NOW - 60_000), 'radiance');
    const thisRun = app(v1LiveName('vllm', NOW), 'vllm');
    expect(leftByV1Live([earlier, tabby, radiance, thisRun], MACHINE, NOW)).toEqual([earlier, tabby, radiance, thisRun]);
  });

  it('leaves every app of the owner\'s own alone, however close its name', () => {
    const owners = [
      app('v1-prod', 'vllm'),
      app('v1-mainline', 'vllm'),
      app('my-v1-model', 'vllm'),
      app(`${v1LiveName('vllm', NOW)}-copy`, 'vllm'),
      app(v1LiveName('vllm', NOW - 60_000), 'tabbyapi'),
      app(v1LiveName('tabbyapi', NOW - 60_000), 'vllm'),
      app(v1LiveName('radiance', NOW - 60_000), 'tabbyapi'),
      app(v1LiveName('vllm', NOW - 60_000), 'odoo'),
      app(v1LiveName('vllm', NOW - 60_000), 'vllm', 'machine-other'),
      app(v1LiveName('vllm', NOW + 3_600_000), 'vllm'),
      app(`v1-0${(NOW - 60_000).toString(36)}`, 'vllm'),
    ];
    expect(leftByV1Live(owners, MACHINE, NOW)).toEqual([]);
  });
});

describe('whether the Koala v1-live signs in to is fresh, as npm run dev:reset leaves it', () => {
  const shared = { id: 'd-shared', name: 'shared-model', model: 'StillDeadcode/minicpm5-2b-iq8r' };

  it('is fresh with no default model and no app of the owner\'s on this machine but what an earlier v1-live run left', () => {
    const leftover = app(v1LiveName('vllm', NOW - 60_000), 'vllm');
    expect(notFresh({ defaultModelId: null, models: [], apps: [leftover, app('elsewhere', 'odoo', 'machine-other')], clusterId: MACHINE, now: NOW })).toBeUndefined();
  });

  it('is not fresh with a default model, naming it and how to start over', () => {
    expect(notFresh({ defaultModelId: 'd-shared', models: [shared], apps: [], clusterId: MACHINE, now: NOW }))
      .toBe('this Koala already has a default model (shared-model, serving StillDeadcode/minicpm5-2b-iq8r), so it never asks for a first model; v1 starts from a fresh Koala: npm run dev:reset');
    expect(notFresh({ defaultModelId: 'openrouter:gone', models: [], apps: [], clusterId: MACHINE, now: NOW }))
      .toBe('this Koala already has a default model (openrouter:gone), so it never asks for a first model; v1 starts from a fresh Koala: npm run dev:reset');
  });

  it('is not fresh with apps of the owner\'s on this machine, naming them', () => {
    expect(notFresh({ defaultModelId: null, models: [], apps: [{ ...app('shared-model', 'radiance'), status: 'running' }, app('my-odoo', 'odoo')], clusterId: MACHINE, now: NOW }))
      .toBe(`this Koala already has apps of the owner's on ${MACHINE} (shared-model, running; my-odoo, running); v1 starts from a fresh Koala: npm run dev:reset`);
  });

  it('names both when both are there', () => {
    expect(notFresh({ defaultModelId: 'd-shared', models: [shared], apps: [app('shared-model', 'radiance')], clusterId: MACHINE, now: NOW }))
      .toBe(`this Koala already has a default model (shared-model, serving StillDeadcode/minicpm5-2b-iq8r), so it never asks for a first model, and apps of the owner's on ${MACHINE} (shared-model, running); v1 starts from a fresh Koala: npm run dev:reset`);
  });
});

describe('when destroying a leftover has failed for good', () => {
  it('says the reason a destroy failed with, once the record says it failed', () => {
    expect(destroyFailed({ status: 'running' }, { status: 'failed', failure: 'helm uninstall refused' })).toBe('destroying it failed: helm uninstall refused');
    expect(destroyFailed({ status: 'running' }, { status: 'failed' })).toBe('destroying it failed: and its record says no reason');
  });

  it('does not take the failure of a deploy that failed before the destroy was asked as the destroy\'s', () => {
    expect(destroyFailed({ status: 'failed', failure: 'the image never pulled' }, { status: 'failed', failure: 'the image never pulled' })).toBeUndefined();
    expect(destroyFailed({ status: 'failed', failure: 'the image never pulled' }, { status: 'failed', failure: 'helm uninstall refused' })).toBe('destroying it failed: helm uninstall refused');
  });

  it('says why a destroy was refused before it began', () => {
    expect(destroyFailed({ status: 'running' }, { status: 'running', asked: { refused: { why: 'Temporal is down' } } })).toBe('destroying it was refused: Temporal is down');
  });

  it('keeps waiting while the destroy runs', () => {
    expect(destroyFailed({ status: 'running' }, { status: 'destroying' })).toBeUndefined();
  });
});
