import { describe, expect, it } from 'vitest';
import { koalaReadinessOf, readinessForRevision } from './koala-readiness.js';

describe('whether root has a person\'s Koala ready, from root\'s answer to /api/instances/mine', () => {
  it('is ready only when root records it ready, keeping the chart revision whose setup root heard', () => {
    expect(koalaReadinessOf({ instance: { status: 'ready', detail: 'serving' } })).toEqual({ state: 'ready', line: 'ready: serving' });
    expect(koalaReadinessOf({ instance: { status: 'ready', detail: 'serving', setupRevision: 2 } })).toEqual({ state: 'ready', line: 'ready: serving', revision: 2 });
  });

  it('is failed with root\'s reason when root records it failed', () => {
    expect(koalaReadinessOf({ instance: { status: 'failed', detail: 'the chart\'s backend pod cannot pull its image' } }))
      .toEqual({ state: 'failed', line: 'failed: the chart\'s backend pod cannot pull its image', detail: 'the chart\'s backend pod cannot pull its image' });
    expect(koalaReadinessOf({ instance: { status: 'failed' } })).toEqual({ state: 'failed', line: 'failed: root gave no reason', detail: 'root gave no reason' });
  });

  it('is failed with root\'s reason alone when the setup stopped, however root lets the person go on from it', () => {
    const stopped = { id: 'inst-1', status: 'failed', detail: 'Koala on desk stopped setting itself up at Gitea: no room', attempt: 'provision-koala~b', setupAgain: 'stopped', setupRevision: 3 };
    expect(koalaReadinessOf({ instance: stopped, can: ['set-up-again'] }))
      .toEqual({ state: 'failed', line: 'failed: Koala on desk stopped setting itself up at Gitea: no room', detail: 'Koala on desk stopped setting itself up at Gitea: no room', revision: 3 });
  });

  it('is not yet ready while root records it joining or installing, or has no Koala for the person yet', () => {
    expect(koalaReadinessOf({ instance: { status: 'installing', detail: 'the instance chart is rolling out', setupRevision: 2 } })).toEqual({ state: 'not yet', line: 'installing: the instance chart is rolling out', revision: 2 });
    expect(koalaReadinessOf({ instance: { status: 'joined' } })).toEqual({ state: 'not yet', line: 'joined: root gave no detail' });
    expect(koalaReadinessOf({ instance: null })).toEqual({ state: 'not yet', line: 'waiting: waiting for this computer to put Koala on itself' });
  });

  it('judges readiness only by the setup of the chart revision installed, ignoring an earlier revision whether ready or failed', () => {
    expect(readinessForRevision({ state: 'ready', line: 'ready: Ready', revision: 1 }, 2))
      .toEqual({ state: 'not yet', line: 'waiting: root has chart revision 1 ready, waiting for chart revision 2\'s setup', revision: 1 });
    expect(readinessForRevision({ state: 'ready', line: 'ready: Ready' }, 2))
      .toEqual({ state: 'not yet', line: 'waiting: waiting for chart revision 2\'s setup' });
    expect(readinessForRevision({ state: 'failed', line: 'failed: Gitea stopped', detail: 'Gitea stopped', revision: 1 }, 2))
      .toEqual({ state: 'not yet', line: 'waiting: root has chart revision 1 failed, waiting for chart revision 2\'s setup', revision: 1 });
    expect(readinessForRevision({ state: 'failed', line: 'failed: k3s did not start', detail: 'k3s did not start' }, 2))
      .toEqual({ state: 'failed', line: 'failed: k3s did not start', detail: 'k3s did not start' });
    expect(readinessForRevision({ state: 'ready', line: 'ready: Ready', revision: 2 }, 2))
      .toEqual({ state: 'ready', line: 'ready: Ready', revision: 2 });
    expect(readinessForRevision({ state: 'failed', line: 'failed: Gitea stopped', detail: 'Gitea stopped', revision: 2 }, 2))
      .toEqual({ state: 'failed', line: 'failed: Gitea stopped', detail: 'Gitea stopped', revision: 2 });
    expect(readinessForRevision({ state: 'not yet', line: 'installing: Your GPUs', revision: 2 }, 2))
      .toEqual({ state: 'not yet', line: 'installing: Your GPUs', revision: 2 });
  });

  it('refuses an answer that is not root\'s shape, naming what came', () => {
    expect(() => koalaReadinessOf({ error: 'Unauthorized' })).toThrow('root\'s answer about your Koala is not one it gives: {"error":"Unauthorized"}');
    expect(() => koalaReadinessOf('nope')).toThrow('root\'s answer about your Koala is not one it gives: "nope"');
  });
});
