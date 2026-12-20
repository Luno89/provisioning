import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ProjectMetadata } from '../../platform/lib/types.js';
import { TEST_USER, type HarnessUser } from '../../platform/routes/test-harness.js';
import { projectReachIn } from '../../projects/index.js';
import { ANNS_SHOP, collaboratorOn } from '../../projects/testing/collaborator.js';
import { routesInProcess } from '../../platform/testing/routes.js';
import { equalTo } from '../../platform/testing/matchers.js';
import { customizationsRouter, type CustomizationsRouterDeps } from './customizations.js';

const project = { id: 'p1', name: 'Shop', ownerId: TEST_USER.id, roles: [] } as unknown as ProjectMetadata;

async function setUp(user: HarnessUser = TEST_USER) {
  const customizations = mock<CustomizationsRouterDeps['customizations']>();
  const deps = mock<CustomizationsRouterDeps>({ customizations, projectReach: projectReachIn({ getProjects: async () => [project, ANNS_SHOP] }) });
  const routes = await routesInProcess({ prefix: '/', router: () => customizationsRouter(deps), user });
  return { deps, customizations, routes };
}

describe('what was made in a project\'s live app, for someone the owner put on the project', () => {
  it('stays the owner\'s: it is neither read nor adopted by them', async () => {
    const { customizations, routes } = await setUp(collaboratorOn(ANNS_SHOP.id));
    expect(await routes.get('/p-ann/customizations')).toMatchObject({ status: 403, data: { error: 'Only the owner can change this project.' } });
    expect(await routes.post('/p-ann/customizations/adopt', { refs: ['view:7'] })).toMatchObject({ status: 403, data: { error: 'Your role on this project does not let you propose changes to it.' } });
    expect(customizations.drift).not.toHaveBeenCalled();
    expect(customizations.propose).not.toHaveBeenCalled();
  });
});

describe('what was made in a project\'s live app', () => {
  it('lists it for a project the person owns, and says so for one they do not', async () => {
    const { customizations, routes } = await setUp();
    const drift = { projectId: 'p1', project: 'Shop', state: 'held' as const, module: 'shop_customizations', items: [] };
    customizations.drift.calledWith(TEST_USER.id, 'p1').mockResolvedValue({ ok: true, value: drift });
    expect((await routes.get('/p1/customizations')).data).toEqual(drift);
    const other = await routes.get('/p2/customizations');
    expect([other.status, other.data]).toEqual([404, { error: 'You have no project with that id' }]);
  });

  it('says why the service could not read it', async () => {
    const { customizations, routes } = await setUp();
    customizations.drift.mockResolvedValue({ ok: false, status: 409, error: 'nothing is live yet' });
    const refused = await routes.get('/p1/customizations');
    expect([refused.status, refused.data]).toEqual([409, { error: 'nothing is live yet' }]);
  });

  it('proposes bringing it into git on the project\'s channel and answers with the proposal', async () => {
    const { deps, customizations, routes } = await setUp();
    deps.channelOf.calledWith(project).mockResolvedValue('channel-p1');
    customizations.propose.calledWith(TEST_USER.id, 'p1', equalTo({ refs: ['view:7'] }), equalTo({ conversationId: 'channel-p1' })).mockResolvedValue({ ok: true, value: { id: 'plan-1' } as never });
    const proposed = await routes.post('/p1/customizations/adopt', { refs: ['view:7'] });
    expect([proposed.status, proposed.data]).toEqual([201, { id: 'plan-1' }]);
  });

  it('proposes without a conversation when the project has no channel, and passes the service\'s refusal on', async () => {
    const { deps, customizations, routes } = await setUp();
    deps.channelOf.mockResolvedValue(undefined);
    customizations.propose.calledWith(TEST_USER.id, 'p1', equalTo({ refs: [] }), equalTo({})).mockResolvedValue({ ok: false, status: 400, error: 'name what to bring in' });
    const refused = await routes.post('/p1/customizations/adopt', { refs: [] });
    expect([refused.status, refused.data]).toEqual([400, { error: 'name what to bring in' }]);
    expect((await routes.post('/p2/customizations/adopt', {})).status).toBe(404);
  });
});
