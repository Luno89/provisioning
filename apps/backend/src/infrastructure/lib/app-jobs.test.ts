import { describe, expect, it } from 'vitest';
import { DependencyDownError, type DeploymentMetadata } from '../../platform/index.js';
import { AppBusy, appJobId, askOf, jobUnderway, neverStarted, pipelineRunIdOf, pipelineWorkflowIdOf, resizeAskedOf, startedRecord, waitingOn, whatWasAsked } from './app-jobs.js';

const app = (extra: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id: 'shop1', name: 'shop', clusterId: 'c1', strategy: 'helm', status: 'running', ...extra });

describe('an app job\'s id, from the app and how many jobs it has had', () => {
  it('names the job by the app and its generation, so the same ask always starts the same workflow', () => {
    expect(appJobId('shop1', 3)).toBe('app-shop1-3');
  });

  it('asks the next generation, the first for an app that has had none', () => {
    expect(askOf(app(), 'app-deploy', { at: 't', logPath: '/l' })).toEqual({ action: 'app-deploy', generation: 1, at: 't', logPath: '/l' });
    expect(askOf(app({ generation: 4 }), 'app-resize', { at: 't', logPath: '/l', newStorage: { data: '2Gi' } })).toEqual({ action: 'app-resize', generation: 5, at: 't', logPath: '/l', newStorage: { data: '2Gi' } });
  });

  it('names a build by its project, commit and attempt, so a redelivered push is the same build and a build after it ended is another', () => {
    expect(pipelineWorkflowIdOf('p1', 'a'.repeat(40), 2)).toBe(`pipeline-run-p1-${'a'.repeat(40)}-2`);
    expect(pipelineRunIdOf('p1', 'a'.repeat(40), 2)).toBe(`p1-${'a'.repeat(40)}-2`);
    expect(pipelineWorkflowIdOf('p1', 'a'.repeat(40)), 'a build recorded before attempts keeps its own id').toBe(`pipeline-run-p1-${'a'.repeat(40)}`);
  });
});

describe('whether a job for an app is already under way', () => {
  it('sees an ask not yet started, a followed deploy, resize or sync, and a removal', () => {
    expect(jobUnderway(app({ asked: { action: 'app-resize', generation: 2, at: 't', logPath: '/l' } }))).toBe('app-resize');
    expect(jobUnderway(app({ status: 'deploying', temporalWorkflowId: 'app-shop1-2' }))).toBe('app-deploy');
    expect(jobUnderway(app({ status: 'deploying', temporalWorkflowId: 'app-shop1-2', followedFor: { workflowId: 'app-shop1-2', action: 'app-sync-config' } }))).toBe('app-sync-config');
    expect(jobUnderway(app({ status: 'destroying', temporalWorkflowId: 'app-shop1-3' }))).toBe('app-destroy');
  });

  it('sees nothing under way for an app at rest, or one whose record names no workflow', () => {
    expect(jobUnderway(app())).toBeUndefined();
    expect(jobUnderway(app({ status: 'failed', temporalWorkflowId: 'app-shop1-2' }))).toBeUndefined();
    expect(jobUnderway(app({ status: 'deploying', temporalWorkflowId: '' }))).toBeUndefined();
  });

  it('refuses a second job with a 409 that says what runs and what the person can do', () => {
    const busy = new AppBusy('shop', 'app-resize');
    expect(busy.status).toBe(409);
    expect(busy.message).toBe('shop is already being resized; wait for it or stop it');
  });
});

describe('what an ask carries from being asked to its job\'s record', () => {
  it('is the sizes asked, that settings came with them, and that the model goes too, and nothing that was not asked', () => {
    expect(whatWasAsked({ newStorage: { db: '20Gi' }, withSettings: true, removeModel: true })).toEqual({ newStorage: { db: '20Gi' }, withSettings: true, removeModel: true });
    expect(whatWasAsked({ withSettings: false, removeModel: undefined })).toEqual({});
    expect(whatWasAsked({ signInOnly: true })).toEqual({ signInOnly: true });
    expect(whatWasAsked({ signInOnly: false })).toEqual({});
  });
});

describe('the sizes an app is being grown to', () => {
  it('are those its resize asked while the resize is asked or running, and none once it ended', () => {
    expect(resizeAskedOf(app({ asked: { action: 'app-resize', generation: 2, at: 't', logPath: '/l', newStorage: { data: '2Gi' } } }))).toEqual({ data: '2Gi' });
    expect(resizeAskedOf(app({ status: 'deploying', temporalWorkflowId: 'app-shop1-2', followedFor: { workflowId: 'app-shop1-2', action: 'app-resize', newStorage: { data: '3Gi' } } }))).toEqual({ data: '3Gi' });
    expect(resizeAskedOf(app({ status: 'running', temporalWorkflowId: 'app-shop1-2', followedFor: { workflowId: 'app-shop1-2', action: 'app-resize', newStorage: { data: '3Gi' } } }))).toEqual({});
    expect(resizeAskedOf(app({ status: 'deploying', temporalWorkflowId: 'app-shop1-2', followedFor: { workflowId: 'app-shop1-2', action: 'app-sync-config' } }))).toEqual({});
  });
});

describe('the record once its job has started', () => {
  it('names the workflow, says what it is for, keeps the generation and drops the ask', () => {
    const asked = app({ asked: { action: 'app-resize', generation: 2, at: 't', logPath: '/logs/2.log', newStorage: { data: '2Gi' } }, healthReason: 'slow', deployNotes: ['x'] });
    const started = startedRecord(asked, asked.asked!);
    expect(started).toMatchObject({ status: 'deploying', temporalWorkflowId: 'app-shop1-2', generation: 2, lastLogPath: '/logs/2.log', healthReason: '', deployNotes: [], followedFor: { workflowId: 'app-shop1-2', action: 'app-resize', newStorage: { data: '2Gi' } } });
    expect(started).not.toHaveProperty('asked');
  });

  it('keeps, for a resize, the state the app was in, so a refusal can leave it there, and forgets a resize refused before', () => {
    const asked = app({ status: 'unhealthy', resizeRefused: { asked: { data: '1Gi' }, why: 'a volume can only grow', at: 't0' }, asked: { action: 'app-resize', generation: 2, at: 't', logPath: '/logs/2.log', newStorage: { data: '2Gi' } } });
    const started = startedRecord(asked, asked.asked!);
    expect(started.followedFor).toEqual({ workflowId: 'app-shop1-2', action: 'app-resize', newStorage: { data: '2Gi' }, statusBefore: 'unhealthy' });
    expect(started).not.toHaveProperty('resizeRefused');
  });

  it('keeps the state the app was in for a deploy and a settings change too, and none for a removal, which leaves nothing behind', () => {
    const before = (action: 'app-deploy' | 'app-sync-config' | 'app-destroy') => startedRecord(app({ status: 'running' }), { action, generation: 2, at: 't', logPath: '/l' }).followedFor?.statusBefore;
    expect([before('app-deploy'), before('app-sync-config'), before('app-destroy')]).toEqual(['running', 'running', undefined]);
  });

  it('marks a removal destroying, carrying removeModel only when requested', () => {
    const asked = app({ asked: { action: 'app-destroy', generation: 3, at: 't', logPath: '/logs/3.log' } });
    expect(startedRecord(asked, asked.asked!)).toMatchObject({ status: 'destroying', temporalWorkflowId: 'app-shop1-3', followedFor: { workflowId: 'app-shop1-3', action: 'app-destroy' } });
    expect(startedRecord(asked, asked.asked!).followedFor).not.toHaveProperty('removeModel');

    const withRemove = askOf(app({ generation: 2 }), 'app-destroy', { at: 't', logPath: '/logs/3.log', removeModel: true });
    expect(withRemove).toEqual({ action: 'app-destroy', generation: 3, at: 't', logPath: '/logs/3.log', removeModel: true });
    expect(startedRecord(app({ asked: withRemove }), withRemove).followedFor).toEqual({ workflowId: 'app-shop1-3', action: 'app-destroy', removeModel: true });
  });
});

describe('what an ask waits on when Temporal does not answer', () => {
  it('carries the dependency\'s own since and why', () => {
    const down = new DependencyDownError('temporal', '2026-12-09T10:00:00.000Z', 'it refused the connection (ECONNREFUSED)');
    expect(waitingOn(down, new Date('2026-12-09T11:00:00.000Z'))).toEqual({ dependency: 'temporal', name: 'Temporal', since: '2026-12-09T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' });
  });

  it('starts the wait now with the failure\'s reason when no state was kept for it', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7233'), { code: 'ECONNREFUSED' });
    expect(waitingOn(refused, new Date('2026-12-09T11:00:00.000Z'))).toEqual({ dependency: 'temporal', name: 'Temporal', since: '2026-12-09T11:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' });
    expect(waitingOn(refused, new Date('2026-12-09T11:00:00.000Z'), 'cluster')).toMatchObject({ dependency: 'cluster', since: '2026-12-09T11:00:00.000Z' });
  });
});

describe('a record a dead backend left with no workflow', () => {
  it('is ended when its writer died with the process, and never when a live release run owns it', () => {
    expect(neverStarted(app({ status: 'deploying' }))).toBe('its workflow never started; deploy again');
    expect(neverStarted(app({ status: 'deploying', appType: 'odoo-project' }))).toBeUndefined();
    expect(neverStarted(app({ status: 'deploying', asked: { action: 'app-deploy', generation: 1, at: 't', logPath: '/l' } }))).toBeUndefined();
  });
});

