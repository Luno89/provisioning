import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { type Persona } from '@koala/agent-engine';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { agentsRouter } from './agents.js';
import { AgentService } from '../services/AgentService.js';
import { directoryFromDatabase } from '../../engine-host/registries/agent-directory.js';
import { ENGINE_TOOL_SEEDS } from '../../engine-host/tools/engine-tool-seeds.js';
import { seededAgents, seededProcedures } from '../../extensions/seeds.js';

const quiet = { validateStatus: () => true };

type AgentView = { slug: string; mine: boolean; version: string; contentName: string; image?: unknown };
type Answer = { agents: AgentView[]; agent: AgentView; problems: string[]; error: string };

const PROCEDURES = seededProcedures();

const digger = (over: Partial<Persona> = {}): Persona => ({
  slug: 'digger',
  name: 'Digger',
  description: 'Digs things up',
  version: '1',
  prompt: 'You dig.',
  guidance: '',
  returns: '',
  failures: [],
  procedure: 'tool-rounds',
  tools: ['read_file', 'list_dir'],
  environment: { terminal: true, filesystem: true },
  ...over,
});

const harness = (): Promise<Harness> => mountRouter({
  prefix: '/api/agents',
  router: (db) => agentsRouter({
    agents: new AgentService({
      agents: directoryFromDatabase(db),
      tools: async () => [...ENGINE_TOOL_SEEDS],
      procedures: async () => PROCEDURES,
      images: {
        start: async () => ({ state: 'building', reference: 'registry/koala:abc' }),
        standing: async () => ({ state: 'ready', reference: 'registry/koala:abc' }),
      },
    }),
  }),
});

describe('the agents API', () => {
  it('lists what ships, marked as not yours', async () => {
    const { url, close } = await harness();
    const { data } = await axios.get<Answer>(url('/api/agents'));
    await close();

    expect(data.agents.length).toBe(seededAgents().length);
    expect(data.agents.every((agent) => agent.mine === false)).toBe(true);
  });

  it('saves your own agent and hands back what its image is doing', async () => {
    const { url, close } = await harness();

    const saved = await axios.put<Answer>(`${url('/api/agents/digger')}`, digger());
    const listed = await axios.get<Answer>(url('/api/agents'));
    await close();

    expect(saved.status).toBe(200);
    expect(saved.data.agent).toMatchObject({ slug: 'digger', mine: true, ownerId: TEST_USER.id });
    expect(saved.data.agent.image).toMatchObject({ state: 'building' });
    expect(listed.data.agents.find((agent) => agent.slug === 'digger')).toBeDefined();
  });

  it('refuses one that does not hold together, and says why', async () => {
    const { url, close } = await harness();

    const out = await axios.put<Answer>(`${url('/api/agents/digger')}`, digger({ tools: ['ghost_tool'] }), quiet);
    await close();

    expect(out.status).toBe(400);
    expect(out.data.problems.join(' ')).toContain('"ghost_tool", which is not a tool');
  });

  it('refuses a body that is not the agent the url names', async () => {
    const { url, close } = await harness();

    const out = await axios.put<Answer>(`${url('/api/agents/digger')}`, digger({ slug: 'other' }), quiet);
    await close();

    expect(out.status).toBe(400);
    expect(out.data.error).toContain('is not called "digger"');
  });

  it('reads one back by slug, and says nothing for one that is not there', async () => {
    const { url, close } = await harness();

    const found = await axios.get<Answer>(`${url('/api/agents/executor')}`);
    const missing = await axios.get(`${url('/api/agents/nobody')}`, quiet);
    await close();

    expect(found.data.agent).toMatchObject({ slug: 'executor', mine: false });
    expect(missing.status).toBe(404);
  });

  it('deletes your copy, leaving the built-in, and refuses to delete one that was never yours', async () => {
    const { url, close } = await harness();
    const { contentName } = (await axios.get<Answer>(url('/api/agents/research'))).data.agent;
    await axios.put(url(`/api/agents/research?from=${contentName}`), { ...seededAgents().find((one) => one.slug === 'research')!, prompt: 'Mine.' });

    const removed = await axios.delete(`${url('/api/agents/research')}`);
    const after = await axios.get<Answer>(`${url('/api/agents/research')}`);
    const again = await axios.delete(`${url('/api/agents/research')}`, quiet);
    await close();

    expect(removed.status).toBe(200);
    expect(after.data.agent).toMatchObject({ mine: false });
    expect(again.status).toBe(404);
  });

  it('refuses a save made from an older version, and keeps every version to open, compare and restore', async () => {
    const { url, close } = await harness();
    const first = (await axios.put<Answer>(url('/api/agents/digger'), digger())).data.agent;
    await axios.put(url(`/api/agents/digger?from=${first.contentName}`), digger({ prompt: 'You dig deeper.' }));

    const stale = await axios.put(url(`/api/agents/digger?from=${first.contentName}`), digger({ prompt: 'Mine.' }), quiet);
    const listed = await axios.get<{ versions: { number: number }[] }>(url('/api/agents/digger/versions'));
    const opened = await axios.get(url(`/api/agents/digger/versions/${first.contentName}`));
    const compared = await axios.get(url('/api/agents/digger/versions/compare?before=1&after=2'));
    await axios.delete(url('/api/agents/digger'));
    const deleted = await axios.get<{ deleted: unknown[] }>(url('/api/agents'));
    const restored = await axios.post<Answer>(url('/api/agents/digger/versions/1/restore'));
    await close();

    expect(stale).toMatchObject({ status: 409, data: { newest: { number: 2 }, since: [{ number: 2, by: { kind: 'person', id: TEST_USER.id } }] } });
    expect(listed.data.versions.map((version) => version.number)).toEqual([2, 1]);
    expect(opened.data).toMatchObject({ version: { number: 1 }, contents: { prompt: 'You dig.' } });
    expect(compared.data).toMatchObject({ changed: ['The prompt: 1 line added, 1 line removed'] });
    expect(deleted.data.deleted).toMatchObject([{ id: 'digger', last: 2 }]);
    expect(restored.data.agent).toMatchObject({ version: '3', contentName: first.contentName });
  });
});
