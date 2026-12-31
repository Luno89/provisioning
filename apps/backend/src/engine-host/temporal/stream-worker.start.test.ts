import { describe, expect, it } from 'vitest';
import { nextServed } from './testing/served-stream.js';
import { keepPayloadsIn } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { testKeys } from '../../platform/testing/keys.js';
import { PROJECT_DELETION, type ProjectDeletionEvent } from '../../projects/index.js';
import type { StreamActivities } from './activities.js';

const { startStreamWorker, projectRoom, userRoom } = await import('./stream-worker.js');

describe('a project\'s deletion told through the stream worker', () => {
  it('is kept with each piece of work named for the person, then shown to its owner and the people on it, and an older telling is dropped', async () => {
    keepPayloadsIn({ uri: 'mongodb://127.0.0.1:1/koala', dbName: 'koala' });
    const db = memoryDatabase();
    await db.projects.saveProject({ id: 'p1', name: 'Shop', ownerId: 'u1', appType: 'gitapp', roles: [], createdAt: 'then' });
    await db.projects.markDeleting('p1', { startedAt: 'then', requestedBy: 'u1', mode: 'archive' });
    const sent: Array<{ room: string; channel: string; seq: number }> = [];
    const served = nextServed<StreamActivities>();
    await startStreamWorker({
      services: {} as never,
      io: { to: (room) => ({ emit: (channel, event) => { sent.push({ room, channel, seq: (event as ProjectDeletionEvent).progress.seq }); return true; } }) },
      turnLogs: { appendTurnLog: async () => undefined, lastTurnLogSeq: async () => 0, turnPlace: async () => undefined, turnAboutBuilds: async () => false, markTurnAboutBuilds: async () => undefined, getRunGrantOfRun: async () => undefined },
      projects: async () => [],
      tellWhoSeesBuilds: async () => undefined,
      deletions: { store: db.projects, titles: async (ownerId) => (work) => `${ownerId}'s ${work.type}` },
      connection: { temporal: { address: '127.0.0.1:1', namespace: 'default', caPath: '/nowhere' }, keys: testKeys('stream-start') },
    });
    const { ProjectDeletionChangedActivity: tell } = await served;
    const at = (seq: number) => ({ ownerId: 'u1', projectId: 'p1', progress: { seq, phase: 'deleting' as const, work: [{ workflowId: 'w1', type: 'AgentRunWorkflow', startedAt: 'then', state: 'stopping' as const }], parts: {} } });

    await tell(at(2));
    await tell(at(1));

    expect((await db.projects.deletion('p1'))?.progress).toMatchObject({ seq: 2, work: [{ workflowId: 'w1', what: 'u1\'s AgentRunWorkflow' }] });
    expect(sent).toEqual([
      { room: userRoom('u1'), channel: PROJECT_DELETION, seq: 2 },
      { room: projectRoom('p1'), channel: PROJECT_DELETION, seq: 2 },
    ]);
  });
});
