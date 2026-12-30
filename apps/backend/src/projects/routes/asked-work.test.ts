import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { seedTreeTypes } from '../lib/tree-types.js';
import type { Tree } from '../lib/trees.js';
import { AskedWorkService } from '../services/AskedWorkService.js';
import { PlanService, type PlanAdopter } from '../services/PlanService.js';
import { askedWorkRouter } from './asked-work.js';

async function setUp({ agentsHere = true } = {}) {
  const db = memoryDatabase();
  await seedTreeTypes(db.projects);
  const adopter = mock<PlanAdopter>();
  adopter.adoptPlan.mockImplementation(async (_ownerId, id) => `adopt-plan-${id}`);
  const changed: string[] = [];
  const growers: string[] = [];
  const asked = new AskedWorkService({
    store: db.projects,
    plans: new PlanService({ store: db.projects, adopter }),
    agentRuns: async (_ownerId, agent) => { growers.push(agent); return agentsHere; },
  });
  const routes = await routesInProcess({ prefix: '/', router: () => askedWorkRouter({ asked, changed: (ownerId) => { changed.push(ownerId); } }), db });
  const kept = async () => ({ trees: await db.projects.getTrees(), plans: await db.projects.getPlanProposals(TEST_USER.id) });
  return { db, adopter, changed, growers, routes, kept };
}

const question = 'Which queue should we use?\nWe have three to pick from.';

describe('asking Koala for work without a project', () => {
  it('keeps the question, begins the work at once by the way every plan is worked, and answers with where to follow it', async () => {
    const { adopter, changed, growers, routes, kept } = await setUp();

    const answer = await routes.post('/asked', { question, type: 'research-paper' });

    expect(answer.status).toBe(201);
    const made = answer.data as Tree;
    const { trees, plans } = await kept();
    expect(trees).toEqual([made]);
    expect(made).toMatchObject({ ownerId: TEST_USER.id, name: 'Which queue should we use?', goal: question, type: 'research-paper', projectIds: [] });
    expect(plans).toMatchObject([{ status: 'adopting', plan: { treeId: made.id, branches: [{ leaves: [{ body: question, tasks: [{ description: question }] }] }] } }]);
    expect(adopter.adoptPlan).toHaveBeenCalledWith(TEST_USER.id, plans[0]!.id);
    expect(growers).toEqual(['grove-paper']);
    expect(changed).toEqual([TEST_USER.id]);
  });

  it('refuses what cannot be worked without a project, saying why, and keeps nothing', async () => {
    const { adopter, changed, routes, kept } = await setUp();
    const said = async (body: Record<string, unknown>) => { const answer = await routes.post('/asked', body); return [answer.status, (answer.data as { error: string }).error]; };
    expect(await said({ question: ' ', type: 'research-paper' })).toEqual([400, 'Say what you want to know, or have made.']);
    expect(await said({ question, type: 'nonsense' })).toEqual([400, 'There is no project type "nonsense".']);
    expect(await said({ question, type: 'ui-app' })).toEqual([400, 'UI application is built and deployed from a repository, so it needs a project.']);
    expect(await said({ question, type: 'research-paper', version: '9' })).toEqual([400, 'This type has no versions to choose from.']);
    expect(await kept()).toEqual({ trees: [], plans: [] });
    expect(adopter.adoptPlan).not.toHaveBeenCalled();
    expect(changed).toEqual([]);
  });

  it('says which agent is missing when nothing here can work that kind, and keeps nothing', async () => {
    const { routes, kept } = await setUp({ agentsHere: false });
    const answer = await routes.post('/asked', { question, type: 'research-paper' });
    expect(answer).toMatchObject({ status: 409, data: { error: 'Research paper is worked by the agent "grove-paper", which is not one of your agents or is switched off under Agents, Extensions.' } });
    expect(await kept()).toEqual({ trees: [], plans: [] });
  });

  it('keeps nothing when the work could not begin, and says so', async () => {
    const { adopter, changed, routes, kept } = await setUp();
    adopter.adoptPlan.mockResolvedValueOnce(undefined);
    const answer = await routes.post('/asked', { question, type: 'research-paper' });
    expect(answer).toMatchObject({ status: 503, data: { error: 'Koala could not begin: Temporal is not reachable. Nothing was kept, so you can ask again.' } });
    adopter.adoptPlan.mockRejectedValueOnce(new Error('no pollers'));
    expect(await routes.post('/asked', { question, type: 'research-paper' })).toMatchObject({ status: 503, data: { error: 'Koala could not begin: no pollers. Nothing was kept, so you can ask again.' } });
    expect(await kept()).toEqual({ trees: [], plans: [] });
    expect(changed).toEqual([]);
  });
});
