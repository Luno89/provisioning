import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import axios from 'axios';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { projectsRouter } from '../../projects/routes/projects.js';
import { mock } from 'vitest-mock-extended';
import { ProjectRemovalService, type ProjectPurges, type RestoredNeeds, type ProjectRemovalState } from '../../projects/services/ProjectRemovalService.js';

let harness: Harness;
let started: string[];
let states: Map<string, ProjectRemovalState>;

beforeEach(async () => {
  started = [];
  states = new Map();
  harness = await mountRouter({
    prefix: '/api/projects',
    router: async (db) => {
      await db.projects.saveProject({ id: 'p1', name: 'shop', ownerId: TEST_USER.id, giteaOwner: 'koala-t', giteaRepo: 'shop', appType: 'gitapp', roles: [], createdAt: 'then' });
      await db.projects.saveProject({ id: 'p2', name: 'theirs', ownerId: 'someone-else', appType: 'gitapp', roles: [], createdAt: 'then' });
      await db.projects.saveTree({ id: 't1', ownerId: TEST_USER.id, name: 'Shop features', type: 'software', projectIds: ['p1'], createdAt: 'then', updatedAt: 'then' } as never);
      const removal = new ProjectRemovalService({
        store: db,
        purges: mock<ProjectPurges>(),
        needs: mock<RestoredNeeds>(),
        now: () => 'now',
        workflows: {
          start: async (_type, workflowId) => { started.push(workflowId); states.set(workflowId, { state: 'running', done: [] }); },
          state: async (workflowId) => states.get(workflowId) ?? { state: 'none' },
        },
      });
      const unused = (): never => { throw new Error('not used by this test'); };
      return projectsRouter({
        db, removal, projectReach: unused,
        projectRepoService: { createProject: unused }, temporalBridge: { promoteProjectBuild: unused, askBuildAgain: unused, withdrawBuild: unused },
        giteaService: { getCommit: unused }, clusterService: { getById: unused }, changed: unused,
      });
    },
  });
});

afterEach(async () => {
  await harness.close();
});

const call = (method: 'get' | 'delete', path: string, data?: unknown) => axios.request<Record<string, unknown>>({ method, url: harness.url(path), data, validateStatus: () => true });

describe('deleting a project', () => {
  it('previews what goes with it, and deletes it once its name is typed', async () => {
    expect((await call('get', '/api/projects/p1/removal')).data).toEqual({
      name: 'shop', repository: 'koala-t/shop', trees: [{ id: 't1', name: 'Shop features', leaves: 0, conversations: 0 }], keptConversations: 0, builds: 0, apps: [],
    });
    expect((await call('delete', '/api/projects/p1', { confirm: 'Shop', mode: 'permanent' })).status).toBe(400);

    const removed = await call('delete', '/api/projects/p1', { confirm: 'shop', mode: 'permanent' });
    expect(removed.status).toBe(202);
    expect(started).toEqual(['delete-project-p1']);
    const deletion = { startedAt: 'now', requestedBy: TEST_USER.id, mode: 'permanent', phase: 'deleting' };
    expect(removed.data.deletion).toEqual(deletion);
    expect((await harness.db.projects.getProjects()).find((project) => project.id === 'p1')?.removal).toEqual(deletion);
    expect((await call('get', '/api/projects/p1/removal')).data.deletion).toEqual(deletion);
  });

  it('lists the app built from it among what goes, and starts deleting it all the same', async () => {
    await harness.db.infrastructure.saveDeployment({ id: 'd1', name: 'shop-web', clusterId: 'c', strategy: 'helm', gitappProjectId: 'p1', ownerId: TEST_USER.id } as never);
    expect((await call('get', '/api/projects/p1/removal')).data.apps).toEqual(['shop-web']);
    expect((await call('delete', '/api/projects/p1', { confirm: 'shop', mode: 'permanent' })).status).toBe(202);
    expect(started).toEqual(['delete-project-p1']);
  });

  it('is refused for someone else\'s project', async () => {
    expect((await call('get', '/api/projects/p2/removal')).status).toBe(404);
    expect((await call('delete', '/api/projects/p2', { confirm: 'theirs', mode: 'permanent' })).status).toBe(404);
  });
});
