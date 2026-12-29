import { describe, it, expect, beforeEach } from 'vitest';
import type { Database } from '../../platform/lib/db-interface.js';
import type { AgentChange, PromptComparison } from '../lib/agent-changes.js';
import { AgentChangeService } from '../services/AgentChangeService.js';

let db: Database;
let savedPrompts: [string, string][];
let handed: string[];
let refuse: string[] | undefined;
let promptNow: string;

const changes = () => new AgentChangeService({
  store: db.checks,
  savePrompt: async (_ownerId, agent, prompt, from) => {
    if (refuse) return { saved: false, problems: refuse };
    if (from !== promptNow) return { saved: false, stale: true, problems: ['its prompt changed since'] };
    savedPrompts.push([agent, prompt]);
    return { saved: true };
  },
  handOff: async (_ownerId, message) => { handed.push(message); return { conversationId: 'conv-builder', runId: 'run-builder' }; },
  now: () => 'now',
});

const prompt = (over: Partial<AgentChange> = {}): AgentChange => ({ id: 'c1', ownerId: 'u1', kind: 'prompt', agent: 'koala', prompt: 'new prompt', currentPrompt: 'old prompt', why: 'it guessed', status: 'ready', createdAt: 'a', ...over } as AgentChange);
const request = (over: Partial<AgentChange> = {}): AgentChange => ({ id: 'r1', ownerId: 'u1', kind: 'procedure', agent: 'research', procedure: 'research', request: 'end failed on an empty reply', why: 'run r-3 ended ok with nothing', status: 'proposed', createdAt: 'b', ...over } as AgentChange);

export function agentChangeServiceBehaviour(make: () => Promise<Database>): void {
  beforeEach(async () => {
    db = await make();
    savedPrompts = [];
    handed = [];
    refuse = undefined;
    promptNow = 'old prompt';
  });

  describe('a proposed prompt change', () => {
    it('is accepted only once the bench has compared it, saving the agent with the new prompt — or the person\'s edit of it', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', prompt({ status: 'comparing' }));
      expect(await changes().accept('u1', 'c1')).toMatchObject({ accepted: false, status: 409 });

      await db.checks.saveEvalRecord('evalAgentChanges', prompt());
      expect(await changes().accept('u1', 'c1', 'edited prompt')).toMatchObject({ accepted: true, change: { status: 'accepted', prompt: 'edited prompt' } });
      expect(savedPrompts).toEqual([['koala', 'edited prompt']]);
    });

    it('stays waiting when the agent cannot be saved with it, saying why', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', prompt());
      refuse = ['the prompt is empty'];
      expect(await changes().accept('u1', 'c1')).toEqual({ accepted: false, status: 400, problems: ['the prompt is empty'] });
      expect((await changes().list('u1'))[0]!.status).toBe('ready');
    });

    it('is refused, and stays waiting, when the prompt it was made from is no longer the agent\'s', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', prompt());
      promptNow = 'a prompt saved since';
      expect(await changes().accept('u1', 'c1')).toEqual({ accepted: false, status: 409, problems: ['its prompt changed since'] });
      expect((await changes().list('u1'))[0]!.status).toBe('ready');
      expect(savedPrompts).toEqual([]);
    });

    it('only counts waiting ones as pending for the bench, and can be dismissed', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', prompt({ status: 'proposed' }));
      await db.checks.saveEvalRecord('evalAgentChanges', prompt({ id: 'c2', status: 'accepted' }));
      expect((await changes().pending('u1')).map((change) => change.id)).toEqual(['c1']);
      expect(await changes().dismiss('u1', 'c1')).toBe(true);
      expect(await changes().dismiss('u1', 'c2')).toBe(false);
    });

    it('shows the bench comparing it, then ready with what the comparison found, and no longer pending', async () => {
      const comparison: PromptComparison = { runId: 'bench-1', checkedAt: '2026-12-11T10:00:00.000Z', scenarios: [], better: ['answers the DNS question'], worse: [] };
      await db.checks.saveEvalRecord('evalAgentChanges', prompt({ status: 'proposed' }));
      await changes().comparing('u1', 'c1');
      expect((await changes().list('u1'))[0]).toMatchObject({ status: 'comparing' });
      expect(await changes().settle('u1', 'c1', comparison)).toMatchObject({ status: 'ready', comparison });
      expect((await changes().list('u1'))[0]).toMatchObject({ status: 'ready', comparison });
      expect(await changes().pending('u1')).toEqual([]);
    });

    it('leaves a change the person already decided as it is when the bench compares or settles it, and anything not a prompt change', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', prompt({ status: 'accepted' }));
      await db.checks.saveEvalRecord('evalAgentChanges', request());
      await changes().comparing('u1', 'c1');
      await changes().comparing('u1', 'r1');
      const comparison: PromptComparison = { checkedAt: '2026-12-11T10:00:00.000Z', scenarios: [], better: [], worse: [] };
      expect(await changes().settle('u1', 'c1', comparison)).toBeUndefined();
      expect(await changes().settle('u1', 'r1', comparison)).toBeUndefined();
      expect(await changes().settle('u1', 'gone', comparison)).toBeUndefined();
      expect((await changes().list('u1')).map((change) => [change.id, change.status]).sort()).toEqual([['c1', 'accepted'], ['r1', 'proposed']]);
    });
  });

  describe('a change decided twice at once', () => {
    it.each([
      { what: 'a prompt change accepted', change: prompt, decide: () => changes().accept('u1', 'c1'), done: () => savedPrompts },
      { what: 'a procedure request handed over', change: request, decide: () => changes().handOver('u1', 'r1'), done: () => handed },
    ])('carries out $what twice at once only once, refusing the second', async ({ change, decide, done }) => {
      await db.checks.saveEvalRecord('evalAgentChanges', change());
      const outcomes = await Promise.all([decide(), decide()]);
      expect(done()).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.accepted)).toHaveLength(1);
      expect(outcomes.find((outcome) => !outcome.accepted)).toMatchObject({ accepted: false, status: 409 });
    });

    it('does not hand over a request dismissed at the same moment', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', request());
      const [outcome, dismissed] = await Promise.all([changes().handOver('u1', 'r1'), changes().dismiss('u1', 'r1')]);
      expect([outcome.accepted, dismissed].filter(Boolean)).toHaveLength(1);
      expect(handed).toHaveLength(outcome.accepted ? 1 : 0);
      expect((await db.checks.getEvalRecord<AgentChange>('evalAgentChanges', 'u1', 'r1'))?.status).toBe(outcome.accepted ? 'handed-over' : 'dismissed');
    });
  });

  describe('a procedure change request', () => {
    it('is handed to the agent builder with what should change and why, and remembers which conversation took it', async () => {
      await db.checks.saveEvalRecord('evalAgentChanges', request());

      const outcome = await changes().handOver('u1', 'r1');

      expect(outcome).toMatchObject({ accepted: true, change: { status: 'handed-over', conversationId: 'conv-builder', runId: 'run-builder' } });
      expect(handed[0]).toContain('A change to the procedure "research" was requested, for the agent "research".');
      expect(handed[0]).toContain('What should change: end failed on an empty reply');
      expect(handed[0]).toContain('Why: run r-3 ended ok with nothing');
      expect(await changes().handOver('u1', 'r1')).toMatchObject({ accepted: false, status: 409 });
    });
  });
}
