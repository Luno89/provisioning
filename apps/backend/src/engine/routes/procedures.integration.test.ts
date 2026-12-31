import { arrayWith, matching, objectWith } from '../../platform/lib/test-matchers.js';
import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { BUILT_IN_GROUPS, EXAMPLE_PROCEDURE, PROCEDURE_SCHEMA, RESEARCH_V2, builtInCatalogue, defineGroup } from '@koala/agent-engine/procedure';
import { ExtensionService } from '../services/ExtensionService.js';
import { INSTALLED_EXTENSIONS, platformCatalogue, platformGroups } from '../../extensions/installed.js';
import { procedureToBuilderCode } from '@koala/agent-engine/procedure-builder';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { proceduresRouter } from './procedures.js';
import { procedureSavesFor } from '../services/ProcedureSaves.js';
import { procedureServiceOn } from '../testing/procedure-service.js';

const harness = (): Promise<Harness> => mountRouter({
  prefix: '/api/procedures',
  router: (db) => proceduresRouter({ procedures: procedureServiceOn(db) }),
});

const nameOf = async (h: Harness, id: string): Promise<string> => (await axios.get<{ contentName: string }>(h.url(`/api/procedures/${id}`))).data.contentName;

const quiet = { validateStatus: () => true };

type Listed = { procedures: { id: string; mine: boolean; version: string }[]; unreadable: unknown[] };
type Saved = { procedure: { version: string; name: string; nodes: { id: string }[] }; contentName: string; problems: { message: string }[] };

describe('procedures routes', () => {
  it('lists the built-ins, marked as not yours', async () => {
    const h = await harness();
    const res = await axios.get<Listed>(h.url('/api/procedures'));

    expect(res.data.procedures.map((p) => p.id)).toEqual(arrayWith(['research', 'tool-rounds', 'delivery']));
    expect(res.data.procedures.find((p) => p.id === 'research')).toMatchObject({ mine: false, version: '5' });
    expect(res.data.unreadable).toEqual([]);

    await h.close();
  });

  it('reads one procedure in full, and says when there is none', async () => {
    const h = await harness();

    expect((await axios.get(h.url('/api/procedures/research'))).data).toEqual({ procedure: RESEARCH_V2, mine: false, contentName: matching(/^[0-9a-f]{64}$/) });
    expect((await axios.get(h.url('/api/procedures/ghost'), quiet)).status).toBe(404);

    await h.close();
  });

  it('checks a procedure without saving it, naming each problem\'s node', async () => {
    const h = await harness();
    const res = await axios.post<Saved>(h.url('/api/procedures/check'), { ...EXAMPLE_PROCEDURE, flow: [] });

    expect(res.status).toBe(200);
    expect(res.data.problems).toContainEqual(objectWith({ node: 'turn', exit: 'toolCalls' }));
    expect((await axios.get<Listed>(h.url('/api/procedures'))).data.procedures.some((p) => p.id === 'quick-answer')).toBe(false);

    await h.close();
  });

  it('saves your own copy, bumping the version each save, and only you see it', async () => {
    const h = await harness();

    const first = await axios.put<Saved>(h.url('/api/procedures/quick-answer'), EXAMPLE_PROCEDURE);
    const second = await axios.put<Saved>(h.url(`/api/procedures/quick-answer?from=${await nameOf(h, 'quick-answer')}`), { ...EXAMPLE_PROCEDURE, name: 'Quicker' });
    const stale = await axios.put(h.url(`/api/procedures/quick-answer?from=${first.data.contentName}`), { ...EXAMPLE_PROCEDURE, name: 'Quickest' }, quiet);
    expect(first.data.procedure.version).toBe('1');
    expect(second.data.procedure.version).toBe('2');
    expect(stale).toMatchObject({ status: 409, data: { newest: { number: 2 }, since: [{ number: 2, by: { kind: 'person', id: TEST_USER.id } }] } });
    expect((await axios.get(h.url('/api/procedures/quick-answer'))).data).toMatchObject({ mine: true, procedure: { version: '2' } });

    h.setUser({ ...TEST_USER, id: 'someone-else' });
    expect((await axios.get(h.url('/api/procedures/quick-answer'), quiet)).status).toBe(404);

    await h.close();
  });

  it('shadows a built-in with your copy, and deleting the copy brings the built-in back', async () => {
    const h = await harness();

    const builtIn = await nameOf(h, 'research');
    await axios.put(h.url(`/api/procedures/research?from=${builtIn}`), { ...RESEARCH_V2, budget: { maxRounds: 9 } });
    expect((await axios.get(h.url('/api/procedures/research'))).data).toMatchObject({ mine: true, procedure: { budget: { maxRounds: 9 } } });

    expect((await axios.delete(h.url('/api/procedures/research'))).status).toBe(200);
    expect((await axios.get(h.url('/api/procedures/research'))).data).toEqual({ procedure: RESEARCH_V2, mine: false, contentName: builtIn });
    expect((await axios.delete(h.url('/api/procedures/research'), quiet)).status).toBe(404);

    await h.close();
  });

  it('keeps every version after the copy is deleted, opens and compares them, and restores one as the next number', async () => {
    const h = await harness();
    const first = await axios.put<Saved>(h.url('/api/procedures/quick-answer'), EXAMPLE_PROCEDURE);
    await axios.put(h.url(`/api/procedures/quick-answer?from=${first.data.contentName}`), { ...EXAMPLE_PROCEDURE, name: 'Quicker' });
    await axios.delete(h.url('/api/procedures/quick-answer'));

    expect((await axios.get<{ deleted: unknown[] }>(h.url('/api/procedures'))).data.deleted).toMatchObject([{ id: 'quick-answer', last: 2 }]);
    expect((await axios.get(h.url('/api/procedures/quick-answer/versions'))).data).toMatchObject({ versions: [{ number: 2, changed: ['The name went from "Quick answer" to "Quicker"'] }, { number: 1 }] });
    expect((await axios.get(h.url(`/api/procedures/quick-answer/versions/${first.data.contentName}`))).data).toMatchObject({ version: { number: 1 }, contents: { name: 'Quick answer' } });
    expect((await axios.get(h.url('/api/procedures/quick-answer/versions/compare?before=1&after=2'))).data).toMatchObject({ changed: ['The name went from "Quick answer" to "Quicker"'], before: { number: 1 }, after: { number: 2 } });

    const restored = await axios.post<Saved>(h.url('/api/procedures/quick-answer/versions/1/restore'));
    expect(restored.data).toMatchObject({ contentName: first.data.contentName, procedure: { version: '3', name: 'Quick answer' } });

    h.setUser({ ...TEST_USER, id: 'someone-else' });
    expect((await axios.get(h.url('/api/procedures/quick-answer/versions'))).data).toEqual({ versions: [] });
    expect((await axios.get(h.url(`/api/procedures/quick-answer/versions/${first.data.contentName}`), quiet)).status).toBe(404);
    await h.close();
  });

  it('refuses to save what does not check clean, what is not this format, or under another id', async () => {
    const h = await harness();

    const broken = await axios.put<Saved>(h.url('/api/procedures/quick-answer'), { ...EXAMPLE_PROCEDURE, flow: [] }, quiet);
    const old = await axios.put<Saved>(h.url('/api/procedures/old'), { id: 'old', initialStep: 'x', nodes: [] }, quiet);
    const renamed = await axios.put<Saved>(h.url('/api/procedures/other'), EXAMPLE_PROCEDURE, quiet);

    expect(broken.status).toBe(400);
    expect(old.data.problems[0]?.message).toMatch(/needs "schema": 2/);
    expect(renamed.data.problems[0]?.message).toBe('this procedure is "quick-answer", not "other"');
    expect((await axios.get<Listed>(h.url('/api/procedures'))).data.procedures.some((p) => p.mine)).toBe(false);

    await h.close();
  });

  it('saves a procedure written as builder code, placing nodes the code did not position, and says where code is wrong', async () => {
    const h = await harness();
    const code = procedureToBuilderCode({ ...RESEARCH_V2, id: 'from-code', name: 'From code' }, { catalogue: builtInCatalogue(), groups: BUILT_IN_GROUPS })
      .replace(/\n  p\.layout\(\{[\s\S]*?\n  \}\)\n/, '\n');

    const saved = await axios.put<Saved>(h.url('/api/procedures/from-code/builder'), { code }, quiet);
    const broken = await axios.put<Saved>(h.url('/api/procedures/from-code/builder'), { code: code.replace("turn.on('answered', answered)", "turn.on('answerd', answered)") }, quiet);
    const escaping = await axios.put<Saved>(h.url('/api/procedures/from-code/builder'), { code: code.replace('(p) => {', '(p) => {\n  process.exit(1)') }, quiet);

    expect(saved.status).toBe(200);
    expect(saved.data.procedure).toMatchObject({ id: 'from-code', name: 'From code', version: '1', start: 'provision' });
    expect(saved.data.procedure.nodes.map((node) => node.id)).toEqual(RESEARCH_V2.nodes.map((node) => node.id));
    expect(broken.status).toBe(400);
    expect(broken.data.problems[0]?.message).toMatch(/^line \d+, column \d+: Model Turn "turn" has no exit called "answerd"/);
    expect(escaping.status).toBe(400);
    expect(escaping.data.problems[0]?.message).toContain('"process" is not declared');
    await h.close();
  });

  it("reports each model's track record on a procedure, and only the caller's own runs", async () => {
    let db: Parameters<Parameters<typeof mountRouter>[0]['router']>[0] | undefined;
    const h = await mountRouter({
      prefix: '/api/procedures',
      router: (database) => {
        db = database;
        return proceduresRouter({
          procedures: procedureServiceOn(database),
        });
      },
    });
    const effort = (runId: string, ownerId: string, rounds: number) => db!.engine.saveRunEffort({
      runId, ownerId, agentSlug: 'research', procedureId: 'research', procedureVersion: '2', modelKey: 'tabby', modelLabel: 'Tabby',
      outcome: 'ok', rounds, toolCalls: 2, totalTokens: 900, childRuns: 0, longestReply: 0, cappedAt: 0, steps: 12, wallClockMs: 30_000, ask: 'q', limits: {},
      finishedAt: `2026-09-17T00:00:0${runId.slice(-1)}.000Z`,
    });
    for (const [index, rounds] of [3, 4, 4, 5, 6].entries()) await effort(`run-${index}`, TEST_USER.id, rounds);
    await effort('run-9', 'someone-else', 90);

    const res = await axios.get<{ records: unknown[] }>(h.url('/api/procedures/research/track-record'));

    expect(res.status).toBe(200);
    expect(res.data.records).toEqual([objectWith({
      modelKey: 'tabby', runs: 5, successes: 5, typical: objectWith({ rounds: 6 }),
    })]);
    await h.close();
  });

  it('saves a procedure that uses a published operation of the caller\'s, serves it back readable, and refuses it once that extension is off', async () => {
    let extensions: ExtensionService | undefined;
    const h = await mountRouter({
      prefix: '/api/procedures',
      router: (database) => {
        extensions = new ExtensionService({ store: database.engine, saves: procedureSavesFor(database), installed: INSTALLED_EXTENSIONS, catalogue: platformCatalogue, sharedGroups: platformGroups });
        const published = (ownerId: string) => extensions!.groups(ownerId);
        return proceduresRouter({
          procedures: procedureServiceOn(database, {
            known: async () => ({ tools: new Set(), agents: new Set() }),
            hidden: (ownerId) => extensions!.hidden(ownerId),
            published,
          }),
        });
      },
    });
    const shout = defineGroup('shout', {
      title: 'Shout', describe: 'Passes it on.',
      inputs: { text: { type: 'text', describe: 'What to say.', required: true } },
      outputs: {},
      exits: { done: { describe: 'Said.' }, quiet: { describe: 'Nothing said.' } },
    }, (g) => {
      const said = g.condition('said', { value: g.inputs.text }, { expression: 'not empty(value)' });
      g.start(said);
      said.on('true', g.exits.done);
      said.on('false', g.exits.quiet);
      g.layout({ said: [0, 0] });
    });
    await extensions!.create(TEST_USER.id, { id: 'loud', title: 'Loud' });
    await extensions!.publish(TEST_USER.id, 'loud', 'shout', shout);
    const greeter = {
      schema: PROCEDURE_SCHEMA, id: 'greeter', version: '1', name: 'Greeter', describe: 'greets', budget: {}, start: 'shout',
      nodes: [
        { id: 'hello', kind: 'text', settings: { text: 'hi' }, position: { x: 0, y: 0 } },
        { id: 'shout', kind: 'group', group: 'loud.shout@1', settings: {}, position: { x: 260, y: 0 } },
        { id: 'done', kind: 'finish', settings: { outcome: 'ok' }, position: { x: 520, y: 0 } },
      ],
      wires: [{ from: { node: 'hello', socket: 'text' }, to: { node: 'shout', socket: 'text' } }],
      flow: [{ from: 'shout', exit: 'done', to: 'done' }, { from: 'shout', exit: 'quiet', to: 'done' }],
      groups: [],
    };

    const saved = await axios.put<Saved>(h.url('/api/procedures/greeter'), greeter, quiet);
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    const listed = await axios.get<Listed>(h.url('/api/procedures'));
    expect(listed.data.procedures.map((procedure) => procedure.id)).toContain('greeter');
    expect(listed.data.unreadable).toEqual([]);

    await extensions!.setEnabled(TEST_USER.id, 'loud', false);
    const refused = await axios.put<Saved>(h.url(`/api/procedures/greeter?from=${saved.data.contentName}`), greeter, quiet);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.data)).toMatch(/loud.shout@1, from an extension that is switched off/);
    await h.close();
  });
});
