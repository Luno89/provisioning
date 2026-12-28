import { describe, expect, it } from 'vitest';
import { partsWhy, RUNS_WITHOUT_LABEL, withoutParts } from './optional-parts.js';
import { rolloutOf } from './rollout.js';

const PART = { [RUNS_WITHOUT_LABEL]: 'photo-recognition' };
const running = { phase: 'Running', containerStatuses: [{ name: 'c', ready: true, restartCount: 0, state: { running: {} } }] };
const pod = (name: string, labels: Record<string, string>, status: object, extra: object = {}) => ({ kind: 'Pod', metadata: { name, labels, ...extra }, status });
const main = pod('photos-a', { app: 'photos' }, running);
const noRoom = { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/1 nodes are available: 1 Insufficient nvidia.com/gpu.' }] };
const list = (...items: unknown[]) => ({ items });

describe('a part an app runs without', () => {
  it('is left out of what judges the app, so an app whose other pods run has rolled out', () => {
    const available = { observedGeneration: 1, replicas: 1, updatedReplicas: 1, availableReplicas: 1 };
    const deployment = (name: string, labels: Record<string, string>, status: object) => ({ kind: 'Deployment', metadata: { name, generation: 1, labels }, spec: { replicas: 1 }, status });
    const app = deployment('photos', { app: 'photos' }, available);
    const part = deployment('recognition', PART, { observedGeneration: 1, replicas: 1, updatedReplicas: 1 });
    expect(withoutParts(list(app, part, main, pod('recognition-a', PART, noRoom)))).toEqual(list(app, main));
    expect(rolloutOf(list(app, part), {}).state).toBe('rolling');
    expect(rolloutOf(withoutParts(list(app, part)), {})).toEqual({ state: 'done' });
  });

  it('is said to be running by saying nothing, as is an app that has no such part', () => {
    expect(partsWhy(list(main, pod('recognition-a', PART, running)))).toBe('');
    expect(partsWhy(list(main, pod('photos-b', { app: 'photos' }, noRoom)))).toBe('');
    expect(partsWhy(undefined)).toBe('');
  });

  it('says why it is not running: what the scheduler waits for, or what its pod is stuck on', () => {
    expect(partsWhy(list(main, pod('recognition-a', PART, noRoom))))
      .toBe('photo recognition is not running: recognition-a waits for room: 0/1 nodes are available: 1 Insufficient nvidia.com/gpu.');
    const crashing = { phase: 'Running', containerStatuses: [{ name: 'c', ready: false, restartCount: 4, state: { waiting: { reason: 'CrashLoopBackOff' } } }] };
    expect(partsWhy(list(main, pod('recognition-a', PART, crashing)))).toBe('photo recognition is not running: recognition-a: CrashLoopBackOff');
  });

  it('says it is starting while its image is pulled or its pod is still to be made, judging the pod that stays and not the one being stopped', () => {
    const creating = { phase: 'Pending', containerStatuses: [{ name: 'c', ready: false, state: { waiting: { reason: 'ContainerCreating' } } }] };
    const stopping = pod('recognition-old', PART, running, { deletionTimestamp: '2026-12-27T10:00:00Z' });
    expect(partsWhy(list(main, stopping, pod('recognition-a', PART, creating)))).toBe('photo recognition is still starting: containers not ready yet');
    expect(partsWhy(list(main, { kind: 'Deployment', metadata: { name: 'recognition', labels: PART } }))).toBe('photo recognition is still starting: no pods yet');
  });

  it('names each part that is not running', () => {
    const search = { [RUNS_WITHOUT_LABEL]: 'search' };
    expect(partsWhy(list(pod('recognition-a', PART, noRoom), pod('search-a', search, noRoom))).split('\n')).toEqual([
      expect.stringMatching(/^photo recognition is not running: /), expect.stringMatching(/^search is not running: /),
    ]);
  });
});
