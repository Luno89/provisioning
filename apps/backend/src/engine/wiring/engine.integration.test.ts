import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROCEDURE_SCHEMA, type Procedure } from '@koala/agent-engine/procedure';
import { untilFound, waiting } from '@koala/provision';
import { call, startThreeRoles, type ThreeRoles } from '../../platform/testing/three-roles.js';

let roles: ThreeRoles;
let session = '';

const place = (id: string, kind: string, settings: Record<string, unknown>) => ({ id, kind, settings, position: { x: 0, y: 0 } });

const ASKS_A_PERSON: Procedure = {
  schema: PROCEDURE_SCHEMA,
  id: 'asks-a-person',
  version: '1',
  name: 'Asks a person',
  describe: 'Asks the person which database to use, and ends with their answer.',
  budget: { maxRounds: 2 },
  start: 'ask',
  nodes: [
    place('ask', 'wait-for-person', { prompt: 'Which database?' }),
    place('done', 'finish', { outcome: 'ok' }),
    place('gaveUp', 'finish', { outcome: 'failed' }),
  ],
  wires: [
    { from: { node: 'ask', socket: 'answer' }, to: { node: 'done', socket: 'result' } },
    { from: { node: 'ask', socket: 'reason' }, to: { node: 'gaveUp', socket: 'reason' } },
  ],
  flow: [{ from: 'ask', exit: 'answered', to: 'done' }, { from: 'ask', exit: 'unanswered', to: 'gaveUp' }],
  groups: [],
};

interface Running { items: { workflowId: string; kind: string; waitsFor?: string[] }[] }

beforeAll(async () => {
  roles = await startThreeRoles('engine-wiring', { instanceWorkers: ['engine'] });
  session = await roles.ownerOnInstance();
});

afterAll(async () => {
  await roles?.close();
});

describe('the engine as an instance wires it, for its owner', () => {
  it('a memory the owner deletes while the memory index answers no one is kept, and they are told the index is down, since when and why', async () => {
    const at = roles.instance.url;
    const written = await call<{ id: string }>(`${at}/api/memories`, { method: 'POST', cookie: session, body: { category: 'environment_facts', scope: 'global', title: 'DNS lives at Cloudflare', text: 'The person manages DNS at Cloudflare.' } });
    expect(written.status, JSON.stringify(written.body)).toBe(201);

    const deleted = await call<{ error: string }>(`${at}/api/memories/${written.body.id}`, { method: 'DELETE', cookie: session });

    expect(deleted.status, JSON.stringify(deleted.body)).toBe(503);
    expect(deleted.body.error).toMatch(/^The memory index's (words \(Quickwit\)|meanings \(Qdrant\)) isn't answering since \d\d:\d\d UTC: /);
    expect((await call<{ id: string }[]>(`${at}/api/memories`, { cookie: session })).body.map((memory) => memory.id)).toContain(written.body.id);
  });

  it('an agent the owner saves is theirs, and one that names a tool that does not exist is refused, saying so', async () => {
    const at = roles.instance.url;
    const scout = { slug: 'scout', name: 'Scout', description: 'Looks around', version: '1', prompt: 'You look around.', guidance: '', returns: '', failures: [], procedure: 'tool-rounds', tools: [], environment: {} };

    const refused = await call<{ problems: string[] }>(`${at}/api/agents/scout`, { method: 'PUT', cookie: session, body: { ...scout, tools: ['ghost_tool'] } });
    const saved = await call<{ agent: { slug: string; mine: boolean } }>(`${at}/api/agents/scout`, { method: 'PUT', cookie: session, body: scout });

    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body.problems.join(' ')).toContain('ghost_tool');
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.agent).toMatchObject({ slug: 'scout', mine: true });
  });

  it('a run that attaches a file the owner does not keep is refused, naming the file, and starts nothing', async () => {
    const at = roles.instance.url;
    const refused = await call<{ error: string }>(`${at}/api/engine/runs`, { method: 'POST', cookie: session, body: { agent: 'koala', message: 'Read this.', attachments: [{ fileId: 'not-a-kept-file' }] } });

    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body.error).toBe('not-a-kept-file is not a file you keep');
  });

  it('a run waiting for the owner\'s answer shows on Running as waiting for it, and leaves once they answer', async () => {
    const at = roles.instance.url;
    const procedure = await call(`${at}/api/procedures/${ASKS_A_PERSON.id}`, { method: 'PUT', cookie: session, body: ASKS_A_PERSON });
    expect(procedure.status, JSON.stringify(procedure.body)).toBe(200);
    const asker = { slug: 'asker', name: 'Asker', description: 'Asks which database', version: '1', prompt: 'You ask.', guidance: '', returns: '', failures: [], procedure: ASKS_A_PERSON.id, tools: [], environment: {} };
    const agent = await call(`${at}/api/agents/asker`, { method: 'PUT', cookie: session, body: asker });
    expect(agent.status, JSON.stringify(agent.body)).toBe(200);

    const started = await call<{ runId: string }>(`${at}/api/engine/runs`, { method: 'POST', cookie: session, body: { agent: 'asker', message: 'Set up the shop.' } });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const { runId } = started.body;
    const ended = async (): Promise<string | undefined> => {
      const endings = await call<{ endings: unknown[] }>(`${at}/api/engine/runs/endings?ids=${runId}`, { cookie: session });
      return endings.body.endings.length ? `the run ended: ${JSON.stringify(endings.body.endings)}` : undefined;
    };
    const onRunning = async () => (await call<Running>(`${at}/api/running`, { cookie: session })).body.items.find((item) => item.workflowId === runId);

    const listed = await untilFound('the run to show on Running as waiting for the owner', async () => {
      const run = await onRunning();
      return run?.waitsFor ? run : waiting(run ? 'it shows, waiting for nothing yet' : 'it does not show yet');
    }, ended);
    expect(listed).toMatchObject({ kind: 'run', waitsFor: ['ask'] });

    const answered = await call(`${at}/api/engine/runs/${runId}/answer`, { method: 'POST', cookie: session, body: { nodeId: 'ask', value: 'Postgres' } });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(await untilFound('the answered run to leave Running', async () => ((await onRunning()) ? waiting(`it still shows: ${(await ended()) ?? 'it has not ended yet'}`) : true))).toBe(true);
  });

  it('a conversation whose workspace cannot be saved is kept when the owner deletes it, and they are told why: this instance runs on no machine', async () => {
    const at = roles.instance.url;
    const made = await call<{ id: string }>(`${at}/api/conversations`, { method: 'POST', cookie: session, body: { title: 'A chat to throw away' } });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);

    const deleted = await call<{ error: string }>(`${at}/api/conversations/${made.body.id}`, { method: 'DELETE', cookie: session });

    expect(deleted.status, JSON.stringify(deleted.body)).toBe(409);
    expect(deleted.body.error).toMatch(/^the conversation's workspace could not be saved, so nothing was deleted: this process runs in no cluster of its own/);
    expect((await call(`${at}/api/conversations/${made.body.id}`, { cookie: session })).status).toBe(200);
  });
});
