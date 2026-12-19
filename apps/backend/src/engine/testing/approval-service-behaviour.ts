import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Database } from '../../platform/lib/db-interface.js';
import { ApprovalService } from '../services/ApprovalService.js';
import type { RunGrant } from '../lib/run-grants.js';

const grantOf = (runId: string, ownerId: string, personId: string): RunGrant => ({
  id: `grant-${runId}`, ownerId, personId, runId, principal: { kind: 'person', id: personId, claims: [{ role: 'person' }] }, scope: {}, startedBy: 'person', state: 'live', issuedAt: 'now',
});

export function approvalServiceBehaviour(database: () => Promise<Pick<Database, 'engine'>>): void {
  let db: Pick<Database, 'engine'>;
  const approve = vi.fn(async () => undefined);
  const answer = vi.fn(async () => undefined);
  const cancel = vi.fn(async () => undefined);
  const service = () => new ApprovalService({ store: db.engine, runs: { approve, answer, cancel } });

  beforeEach(async () => {
    db = await database();
    approve.mockClear();
    answer.mockClear();
    cancel.mockClear();
    await db.engine.saveConversation({ id: 'c1', ownerId: 'bo', title: 'chat', messages: [], createdAt: 'now', updatedAt: 'now' });
    await db.engine.appendTurnLog({ turnId: 'run-1', ownerId: 'bo', seq: 1, at: 'now', events: [{ type: 'run.started', runId: 'run-1-check-writer-1' } as never] });
    await db.engine.saveRunGrant(grantOf('run-1', 'bo', 'bo'));
  });

  describe('approving a tool call', () => {
    it('lets only the run\'s owner approve it, for the run itself or one it handed work to', async () => {
      expect(await service().approve('bo', 'run-1-check-writer-1', { callId: 'x', allowed: true })).toBe('sent');
      expect(await service().approve('cy', 'run-1-check-writer-1', { callId: 'x', allowed: true })).toBe('not-yours');
      expect(approve).toHaveBeenCalledTimes(1);
    });

    it('remembers a tool allowed in a conversation, so it is not asked for again there', async () => {
      expect(await service().approve('bo', 'run-1', { callId: 'x', allowed: true, conversation: { id: 'c1', tool: 'update_check' } })).toBe('sent');
      expect((await db.engine.getConversation('bo', 'c1'))?.allowedTools).toEqual(['update_check']);
      await service().approve('bo', 'run-1', { callId: 'y', allowed: true, conversation: { id: 'c1', tool: 'update_check' } });
      expect((await db.engine.getConversation('bo', 'c1'))?.allowedTools).toEqual(['update_check']);
    });

    it('remembers nothing for a refusal, or for a conversation that is not the person\'s', async () => {
      await service().approve('bo', 'run-1', { callId: 'x', allowed: false, conversation: { id: 'c1', tool: 'delete_check' } });
      expect((await db.engine.getConversation('bo', 'c1'))?.allowedTools).toBeUndefined();
      expect(await service().approve('bo', 'run-1', { callId: 'x', allowed: true, conversation: { id: 'not-mine', tool: 'delete_check' } })).toBe('no-such-conversation');
    });

    it('switches on auto mode for the agent asking, or the tree its run works in, before allowing the call', async () => {
      await db.engine.appendTurnLog({ turnId: 'grove-run-t1~abc', ownerId: 'bo', seq: 1, at: 'now', events: [{ type: 'run.started', runId: 'grove-run-t1~abc-grove-leaf-1-executor-1', agentId: 'executor' } as never] });
      await db.engine.saveRunGrant(grantOf('grove-run-t1~abc', 'bo', 'bo'));
      const setAgent = vi.fn(async () => ({ ok: true as const }));
      const setTree = vi.fn(async () => ({ ok: true as const }));
      const withAuto = new ApprovalService({ store: db.engine, runs: { approve, answer, cancel }, autoMode: { setAgent, setTree }, treeOfRun: (turnId) => /^grove-run-([^~]+)~/.exec(turnId)?.[1] });
      const run = 'grove-run-t1~abc-grove-leaf-1-executor-1';

      expect(await withAuto.approve('bo', run, { callId: 'x', allowed: true, auto: 'agent' })).toBe('sent');
      expect(setAgent).toHaveBeenCalledWith('bo', 'executor', { on: true });
      expect(await withAuto.approve('bo', run, { callId: 'y', allowed: true, auto: 'tree' })).toBe('sent');
      expect(setTree).toHaveBeenCalledWith('bo', 't1', { on: true });
      expect(approve).toHaveBeenCalledTimes(2);

      expect(await withAuto.approve('bo', 'run-1-check-writer-1', { callId: 'z', allowed: true, auto: 'tree' })).toEqual({ refused: 'this run is not part of a tree\'s work, so there is no tree to switch auto mode on for' });
      expect(await withAuto.approve('bo', run, { callId: 'w', allowed: false, auto: 'agent' })).toBe('sent');
      expect(setAgent).toHaveBeenCalledTimes(1);
      expect(approve).toHaveBeenCalledTimes(3);
    });
  });

  describe('answering or stopping a run', () => {
    it('reaches only the run\'s owner\'s runs, the ones it handed work to included', async () => {
      expect(await service().answer('bo', 'run-1-check-writer-1', 'decide', 'Cut over')).toBe('sent');
      expect(answer).toHaveBeenCalledWith('run-1-check-writer-1', 'decide', 'Cut over');
      expect(await service().cancel('bo', 'run-1', 'bo@example.com')).toBe('sent');
      expect(cancel).toHaveBeenCalledWith('run-1', 'bo@example.com');
      answer.mockClear();
      cancel.mockClear();
      expect(await service().answer('eve', 'run-1', 'decide', 'Cut over')).toBe('not-yours');
      expect(await service().cancel('eve', 'run-1')).toBe('not-yours');
      expect([answer.mock.calls.length, cancel.mock.calls.length]).toEqual([0, 0]);
    });
  });

  describe('a run a collaborator asked for on the owner\'s Koala', () => {
    beforeEach(async () => {
      await db.engine.appendTurnLog({ turnId: 'run-2', ownerId: 'bo', seq: 1, at: 'now', events: [{ type: 'run.started', runId: 'run-2-research-1' } as never] });
      await db.engine.saveRunGrant(grantOf('run-2', 'bo', 'cy'));
    });

    it('is answered by the collaborator who asked, never by the owner, and the owner can still stop it', async () => {
      expect(await service().approve('cy', 'run-2-research-1', { callId: 'x', allowed: true })).toBe('sent');
      expect(await service().answer('cy', 'run-2', 'decide', 'Yes')).toBe('sent');
      expect(await service().approve('bo', 'run-2', { callId: 'y', allowed: true })).toBe('not-yours');
      expect(await service().answer('bo', 'run-2', 'decide', 'No')).toBe('not-yours');
      expect([approve.mock.calls.length, answer.mock.calls.length]).toEqual([1, 1]);
      expect(await service().cancel('bo', 'run-2', 'bo@example.com')).toBe('sent');
      expect(await service().cancel('cy', 'run-2', 'cy@example.com')).toBe('sent');
      expect(await service().cancel('eve', 'run-2')).toBe('not-yours');
      expect(cancel.mock.calls).toEqual([['run-2', 'bo@example.com'], ['run-2', 'cy@example.com']]);
    });

    it('leaves the owner\'s settings to the owner: allowing a tool in their chat and auto mode are refused to the collaborator', async () => {
      const refused = { refused: 'allowing a tool for the whole chat and auto mode are the project owner\'s to set' };
      expect(await service().approve('cy', 'run-2', { callId: 'x', allowed: true, conversation: { id: 'c1', tool: 'update_check' } })).toEqual(refused);
      expect(await service().approve('cy', 'run-2', { callId: 'x', allowed: true, auto: 'agent' })).toEqual(refused);
      expect((await db.engine.getConversation('bo', 'c1'))?.allowedTools).toBeUndefined();
      expect(approve).not.toHaveBeenCalled();
    });
  });
}
