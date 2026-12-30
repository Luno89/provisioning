import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { Router } from 'express';
import { LANGUAGE_IDS, type Persona } from '@koala/agent-engine';
import { projectsOnly } from '../../platform/index.js';
import { COLLABORATOR_REACHES } from '../../projects/index.js';
import type { MovedOn } from '../services/DefinitionVersions.js';
import type { AgentService, EditableAgent } from '../services/AgentService.js';
import { TEST_USER } from '../../platform/routes/test-harness.js';
import { routesInProcess, type InProcessRoutes } from '../../platform/testing/routes.js';
import { agentsRouter } from './agents.js';

const persona = (over: Partial<Persona> = {}): Persona => ({
  slug: 'executor', name: 'Executor', description: 'Does one task', version: '1', prompt: 'You do one thing.', guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: [], environment: { terminal: true, filesystem: true }, ...over,
});

const NAME = 'a'.repeat(64);
const MOVED_ON: MovedOn = {
  error: 'This agent was saved again since the version you edited: version 2 is the newest. Nothing of yours was saved.',
  newest: { number: 2, name: 'b', mine: true },
  since: [{ number: 2, name: 'b', at: 'then', by: { kind: 'person', id: 'ann' }, changed: ['The prompt: 1 line added'] }],
};

const editable = (over: Partial<Persona> = {}): EditableAgent => ({ ...persona(over), contentName: NAME, mine: false, recallsMemories: false, usedBy: [], toolSources: [], serverSources: [], handOffSources: [] });

let agents: ReturnType<typeof mock<AgentService>>;
let app: InProcessRoutes;

beforeEach(async () => {
  agents = mock<AgentService>();
  app = await routesInProcess({ prefix: '/api/agents', router: () => agentsRouter({ agents }) });
});

describe('/api/agents', () => {
  it('lists the agents the signed-in person can see', async () => {
    agents.list.calledWith(TEST_USER.id).mockResolvedValue([]);
    agents.deleted.calledWith(TEST_USER.id).mockResolvedValue([{ id: 'digger', last: 2, at: 'then' }]);
    expect(await app.get('/api/agents')).toMatchObject({ status: 200, data: { agents: [], deleted: [{ id: 'digger', last: 2, at: 'then' }] } });
  });

  it('lists the tools an agent can be granted with the languages a workspace can be in', async () => {
    agents.grantable.calledWith(TEST_USER.id).mockResolvedValue([]);
    expect(await app.get('/api/agents/tools')).toMatchObject({ status: 200, data: { tools: [], languages: [...LANGUAGE_IDS] } });
  });

  it('reads one agent, and says when there is none', async () => {
    agents.get.calledWith(TEST_USER.id, 'executor').mockResolvedValue(editable());
    expect(await app.get('/api/agents/executor')).toMatchObject({ status: 200, data: { agent: { slug: 'executor' } } });
    expect(await app.get('/api/agents/ghost')).toMatchObject({ status: 404, data: { error: 'There is no agent with that slug' } });
  });

  it('saves the body as the person, with who they are, when it names the agent in the address', async () => {
    agents.save.mockResolvedValue({ saved: true, agent: editable({ name: 'Mine' }) });
    expect(await app.put(`/api/agents/executor?from=${NAME}`, persona())).toMatchObject({ status: 200, data: { agent: { name: 'Mine' } } });
    expect(agents.save).toHaveBeenCalledWith(TEST_USER.id, expect.objectContaining({ slug: 'executor' }), { by: { kind: 'person', id: TEST_USER.id }, from: NAME }, expect.objectContaining({ id: TEST_USER.id }));
  });

  it('refuses a save made from a version that is no longer the newest, saying who saved what since', async () => {
    agents.save.mockResolvedValue({ saved: false, problems: [], movedOn: MOVED_ON });
    expect(await app.put(`/api/agents/executor?from=${NAME}`, persona())).toMatchObject({ status: 409, data: MOVED_ON });
  });

  it('lists the versions of an agent, and opens one by its number or by the name of its contents', async () => {
    agents.versions.calledWith(TEST_USER.id, 'executor').mockResolvedValue(MOVED_ON.since);
    agents.version.calledWith(TEST_USER.id, 'executor', '2').mockResolvedValue({ name: NAME, contents: { slug: 'executor' } });
    expect(await app.get('/api/agents/executor/versions')).toMatchObject({ status: 200, data: { versions: MOVED_ON.since } });
    expect(await app.get('/api/agents/executor/versions/2')).toMatchObject({ status: 200, data: { name: NAME, contents: { slug: 'executor' } } });
    expect(await app.get('/api/agents/executor/versions/99')).toMatchObject({ status: 404, data: { error: 'There is no such version of that agent' } });
  });

  it('compares two versions, and says when one is missing or not named', async () => {
    const comparison = { before: { number: 1, name: 'a', text: 'x' }, after: { number: 2, name: 'b', text: 'y' }, changed: ['Given the tool run_command'] };
    agents.compare.calledWith(TEST_USER.id, 'executor', '1', '2').mockResolvedValue(comparison);
    expect(await app.get('/api/agents/executor/versions/compare?before=1&after=2')).toMatchObject({ status: 200, data: comparison });
    expect(await app.get('/api/agents/executor/versions/compare?before=1&after=99')).toMatchObject({ status: 404, data: { error: 'There is no such version of that agent' } });
    expect(await app.get('/api/agents/executor/versions/compare?after=2')).toMatchObject({ status: 400, data: { error: 'Say which two versions to compare, as "before" and "after"' } });
  });

  it('restores an old version as a new one, checked and refused like any other save', async () => {
    agents.restore.mockResolvedValueOnce({ saved: true, agent: editable({ version: '3' }) });
    expect(await app.post(`/api/agents/executor/versions/1/restore?from=${NAME}`, {})).toMatchObject({ status: 200, data: { agent: { version: '3' } } });
    expect(agents.restore).toHaveBeenCalledWith(TEST_USER.id, 'executor', '1', { by: { kind: 'person', id: TEST_USER.id }, from: NAME }, expect.objectContaining({ id: TEST_USER.id }));

    agents.restore.mockResolvedValueOnce({ saved: false, problems: [], movedOn: MOVED_ON });
    expect(await app.post('/api/agents/executor/versions/1/restore', {})).toMatchObject({ status: 409, data: MOVED_ON });
    agents.restore.mockResolvedValueOnce({ saved: false, problems: ['it is granted "gone", which is not a tool'] });
    expect(await app.post('/api/agents/executor/versions/1/restore', {})).toMatchObject({ status: 400, data: { error: 'That version does not hold together today', problems: ['it is granted "gone", which is not a tool'] } });
    agents.restore.mockResolvedValueOnce(undefined);
    expect(await app.post('/api/agents/executor/versions/99/restore', {})).toMatchObject({ status: 404 });
  });

  it('gives a collaborator on the owner\'s Koala none of an agent\'s versions, and restores nothing for them', async () => {
    const guarded = await routesInProcess({
      prefix: '/api', user: { id: 'bo', email: 'bo@example.com', collaboratesOn: ['p1'] }, claims: { role: 'instance', instanceOwnerId: 'ann' },
      router: () => Router().use(projectsOnly(COLLABORATOR_REACHES, 'ann')).use('/agents', agentsRouter({ agents })),
    });
    expect((await guarded.get('/api/agents/executor/versions')).status).toBe(403);
    expect((await guarded.get('/api/agents/executor/versions/1')).status).toBe(403);
    expect((await guarded.get('/api/agents/executor/versions/compare?before=1&after=2')).status).toBe(403);
    expect((await guarded.post('/api/agents/executor/versions/1/restore', {})).status).toBe(403);
    expect(agents.restore).not.toHaveBeenCalled();
  });

  it('refuses a body that names another agent, before the service is asked', async () => {
    expect(await app.put('/api/agents/executor', persona({ slug: 'other' }))).toMatchObject({ status: 400, data: { error: 'the agent in the body is not called "executor"' } });
    expect(await app.put('/api/agents/executor', [])).toMatchObject({ status: 400 });
    expect(agents.save).not.toHaveBeenCalled();
  });

  it('answers an agent that does not hold together with each problem', async () => {
    agents.save.mockResolvedValue({ saved: false, problems: ['it needs a prompt'] });
    expect(await app.put('/api/agents/executor', persona())).toMatchObject({ status: 400, data: { error: 'The agent does not hold together', problems: ['it needs a prompt'] } });
  });

  it('deletes the person\'s own copy, and says when they have none', async () => {
    agents.remove.calledWith(TEST_USER.id, 'executor').mockResolvedValue(true);
    agents.remove.calledWith(TEST_USER.id, 'ghost').mockResolvedValue(false);
    expect(await app.delete('/api/agents/executor')).toMatchObject({ status: 200, data: { ok: true } });
    expect(await app.delete('/api/agents/ghost')).toMatchObject({ status: 404, data: { error: 'You have no copy of that agent to delete' } });
  });
});
