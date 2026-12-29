import { beforeEach, describe, expect, it } from 'vitest';
import type { Persona } from '@koala/agent-engine';
import { directoryFromDatabase, type AgentDirectory } from '../../engine-host/registries/agent-directory.js';
import { seededAgents } from '../../extensions/seeds.js';
import type { Database } from '../../platform/lib/db-interface.js';
import type { AgentService, EditableAgent } from '../services/AgentService.js';
import { agentServiceOn, saveAgent } from './agent-service.js';
import { byPerson } from './procedure-service.js';

const OWNER = 'u1';
const by = byPerson(OWNER);
const at = '2026-12-29T10:00:00.000Z';
const PROMPT = 'The prompt: 1 line added, 1 line removed';

const digger = (over: Partial<Persona> = {}): Persona => ({
  slug: 'digger', name: 'Digger', description: 'Digs things up', version: '1', prompt: 'You dig.', guidance: '', returns: '', failures: [],
  procedure: 'tool-rounds', tools: ['read_file', 'list_dir'], environment: { terminal: true, filesystem: true }, ...over,
});

export function agentVersionsBehaviour(make: () => Promise<Database>): void {
  let db: Database;
  let agents: AgentService;
  let directory: AgentDirectory;

  beforeEach(async () => {
    db = await make();
    agents = agentServiceOn(db, { now: () => at });
    directory = directoryFromDatabase(db, { now: () => at });
  });

  const saved = async (agent: Persona): Promise<EditableAgent> => {
    const outcome = await saveAgent(agents, OWNER, agent);
    if (!outcome.saved) throw new Error(`not saved: ${JSON.stringify(outcome)}`);
    return outcome.agent;
  };
  const shown = async (slug: string): Promise<EditableAgent> => (await agents.get(OWNER, slug))!;
  const numbers = async (slug: string): Promise<number[]> => (await agents.versions(OWNER, slug)).map((version) => version.number);
  const shipped = (slug: string): Persona => seededAgents().find((agent) => agent.slug === slug)!;

  describe('every save of an agent is a version that is kept', () => {
    it('keeps its prompt, tools and settings together, with who saved it, when, what it was made from and what changed', async () => {
      const first = await saved(digger());
      const second = await saved({ ...first, prompt: 'You dig deeper.', tools: ['read_file'] });

      expect([first.version, second.version]).toEqual(['1', '2']);
      expect(await agents.versions(OWNER, 'digger')).toEqual([
        { number: 2, name: second.contentName, at, by, from: first.contentName, changed: [PROMPT, 'Lost the tool list_dir'] },
        { number: 1, name: first.contentName, at, by, changed: ['It is new'] },
      ]);
      expect((await agents.version(OWNER, 'digger', '1'))?.contents).toMatchObject({ slug: 'digger', prompt: 'You dig.', tools: ['list_dir', 'read_file'] });
      expect(await agents.version('u2', 'digger', first.contentName)).toBeUndefined();
      expect((await agents.compare(OWNER, 'digger', '1', '2'))?.changed).toContain(PROMPT);
    });

    it('keeps nothing the page works out about an agent, so saving one as the page sends it stores its definition alone', async () => {
      const first = await saved(digger());
      await saved({ ...first, prompt: 'You dig deeper.' });
      const [row] = await db.engine.getEnginePersonas(OWNER);
      expect(Object.keys(row!)).toEqual(expect.not.arrayContaining(['mine', 'usedBy', 'toolSources', 'contentName', 'image', 'recallsMemories']));
      expect(row).toMatchObject({ version: '2', prompt: 'You dig deeper.' });
    });

    it('numbers a built-in whose tools alone changed after the version that shipped, and it stays built in', async () => {
      const research = await shown('research');
      const after = await saved({ ...research, tools: [...research.tools, 'run_command'] });

      expect(await db.engine.getEnginePersonas(OWNER)).toEqual([]);
      expect(after).toMatchObject({ mine: false, version: String(Number(research.version) + 1) });
      expect(await shown('research')).toMatchObject({ version: after.version, contentName: after.contentName });
      expect(await agents.versions(OWNER, 'research')).toMatchObject([{ from: research.contentName, changed: ['Given the tool run_command'] }]);
      expect((await agents.version(OWNER, 'research', research.contentName))?.contents).toMatchObject({ prompt: research.prompt });
    });
  });

  describe('a save of an agent that changes nothing', () => {
    it('makes no version and says so', async () => {
      const first = await saved(digger());
      expect(await agents.save(OWNER, first, { by: { kind: 'agent', agent: 'koala', runId: 'r1' }, from: first.contentName })).toMatchObject({ saved: true, unchanged: true, agent: { version: '1' } });
      expect(await numbers('digger')).toEqual([1]);
    });
  });

  describe('a new prompt for an agent, made from the prompt it had', () => {
    it('is saved when that is still its prompt, whatever else changed', async () => {
      await saved(digger());
      await directory.setTools(OWNER, 'digger', ['read_file']);
      expect(await agents.savePrompt(OWNER, 'digger', 'You dig well.', 'You dig.')).toEqual({ saved: true });
      expect(await shown('digger')).toMatchObject({ prompt: 'You dig well.', version: '3' });
    });

    it('is refused when its prompt was saved again since, saying what changed, and nothing is lost', async () => {
      const first = await saved(digger());
      await saved({ ...first, prompt: 'You dig deeper.' });
      expect(await agents.savePrompt(OWNER, 'digger', 'You dig well.', 'You dig.')).toEqual({
        saved: false, stale: true,
        problems: ['The prompt of digger changed since this was proposed, and version 2 is the newest (The prompt: 1 line added, 1 line removed). Nothing was saved: dismiss this and ask for a new proposal, or edit the agent yourself.'],
      });
      expect(await shown('digger')).toMatchObject({ prompt: 'You dig deeper.', version: '2' });
      expect(await agents.savePrompt(OWNER, 'nobody', 'x', 'y')).toEqual({ saved: false, problems: ['there is no agent called "nobody"'] });
    });
  });

  describe('a save of an agent made from a version that is no longer the newest', () => {
    it('is refused with who saved what since, and changes neither its settings nor its tools', async () => {
      const first = await saved(digger());
      const theirs = await saved({ ...first, prompt: 'Theirs.' });
      const refused = await agents.save(OWNER, { ...first, prompt: 'Mine.', tools: ['read_file'] }, { by, from: first.contentName });

      expect(refused).toMatchObject({ saved: false, problems: [], movedOn: { newest: { number: 2, name: theirs.contentName, mine: true }, since: [{ number: 2, by, changed: [PROMPT] }] } });
      expect(await shown('digger')).toMatchObject({ prompt: 'Theirs.', version: '2' });
      expect((await shown('digger')).tools).toEqual(expect.arrayContaining(['read_file', 'list_dir']));
    });

    it('counts a tool given to the agent since as such a version', async () => {
      const first = await saved(digger());
      await directory.setTools(OWNER, 'digger', ['read_file', 'list_dir', 'run_command']);
      expect(await agents.save(OWNER, { ...first, prompt: 'Mine.' }, { by, from: first.contentName })).toMatchObject({ saved: false, movedOn: { newest: { number: 2 }, since: [{ changed: ['Given the tool run_command'] }] } });
    });

    it('lets one of two saves made at the same time in, and refuses the other', async () => {
      const first = await saved(digger());
      const both = await Promise.all(['One.', 'Two.'].map((prompt) => agents.save(OWNER, { ...first, prompt }, { by, from: first.contentName })));
      expect(both.map((outcome) => outcome.saved).sort()).toEqual([false, true]);
      expect(await numbers('digger')).toEqual([2, 1]);
    });
  });

  describe('a change that reaches an agent from elsewhere', () => {
    it('is a version of every agent it changed: a tool that is deleted, a server renamed or removed', async () => {
      await saved(digger());
      await saved(digger({ slug: 'miner', name: 'Miner' }));
      await saved(digger({ slug: 'idler', name: 'Idler', tools: [] }));

      await directory.forgetTool(OWNER, 'list_dir');
      expect([await numbers('digger'), await numbers('miner'), await numbers('idler')]).toEqual([[2, 1], [2, 1], [1]]);
      expect((await agents.versions(OWNER, 'miner'))[0]).toMatchObject({ by, changed: ['Lost the tool list_dir'] });

      await directory.setServers(OWNER, 'digger', ['jira']);
      await directory.renameServer(OWNER, 'jira', 'tickets');
      await directory.forgetServer(OWNER, 'tickets');
      expect(await numbers('digger')).toEqual([5, 4, 3, 2, 1]);
      expect((await db.engine.getEnginePersonas(OWNER)).find((row) => row.slug === 'digger')?.version).toBe('5');
    });

    it('makes no version when it changes nothing', async () => {
      await saved(digger());
      expect(await directory.setTools(OWNER, 'digger', ['read_file', 'list_dir'])).toBe(false);
      expect(await directory.forgetTool(OWNER, 'run_command')).toBe(0);
      expect(await numbers('digger')).toEqual([1]);
    });

    it('is not made at all when its version could not be kept', async () => {
      await saved(digger());
      const failing = directoryFromDatabase({
        transaction: (work) => db.transaction(work),
        engine: new Proxy(db.engine, {
          get: (engine, key) => {
            if (key === 'addDefinitionVersion') return async () => { throw new Error('the disk is full'); };
            const held = Reflect.get(engine, key) as unknown;
            return typeof held === 'function' ? held.bind(engine) as unknown : held;
          },
        }),
      });
      await expect(failing.setTools(OWNER, 'digger', ['read_file'])).rejects.toThrow('the disk is full');
      expect((await shown('digger')).tools).toEqual(expect.arrayContaining(['read_file', 'list_dir']));
    });
  });

  describe('an agent that was deleted', () => {
    it('keeps its versions and goes on counting, and the agents that handed work to it get a version without it', async () => {
      const first = await saved(digger());
      await saved(digger({ slug: 'boss', name: 'Boss', agents: ['digger'] }));
      expect(await agents.remove(OWNER, 'digger')).toBe(true);

      expect((await agents.versions(OWNER, 'boss'))[0]).toMatchObject({ number: 2, changed: ['No longer hands work to digger'] });
      expect(await agents.deleted(OWNER)).toEqual([{ id: 'digger', last: 1, at }]);
      expect((await agents.version(OWNER, 'digger', first.contentName))?.contents).toMatchObject({ prompt: 'You dig.' });

      expect(await agents.restore(OWNER, 'digger', '1', { by })).toMatchObject({ saved: true, agent: { version: '2', contentName: first.contentName } });
      expect(await agents.deleted(OWNER)).toEqual([]);
      expect((await agents.versions(OWNER, 'digger'))[0]).toMatchObject({ number: 2, restores: 1 });
    });

    it('brings the built-in back when it was a copy of one, and the copy can still be restored', async () => {
      const research = await shown('research');
      const mine = await saved({ ...research, prompt: 'Mine.' });
      await agents.remove(OWNER, 'research');

      expect(await shown('research')).toMatchObject({ mine: false, prompt: shipped('research').prompt, version: research.version, contentName: research.contentName });
      expect(await agents.deleted(OWNER)).toEqual([]);
      expect(await agents.restore(OWNER, 'research', mine.version, { by, from: research.contentName })).toMatchObject({ saved: true, agent: { mine: true, prompt: 'Mine.', contentName: mine.contentName } });
    });
  });

  it('refuses to restore a version nobody kept', async () => {
    await saved(digger());
    expect(await agents.restore(OWNER, 'digger', '9', { by })).toBeUndefined();
  });

  it('first keeps an agent that was there before versions were, so what a change replaces is never lost', async () => {
    await db.engine.saveEnginePersona({ ...digger(), tools: undefined, ownerId: OWNER, version: '4' } as never);
    await directory.setTools(OWNER, 'digger', ['read_file']);
    expect(await agents.versions(OWNER, 'digger')).toMatchObject([
      { number: 5, by, changed: ['Given the tool read_file'] },
      { number: 4, by: { kind: 'kept' } },
    ]);
  });
}
