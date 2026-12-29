import { describe, expect, it, vi } from 'vitest';
import { anyOf } from '../../platform/lib/test-matchers.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { EXAMPLE_PROCEDURE } from '@koala/agent-engine/procedure';
import { agentServiceOn, saveAgent } from '../testing/agent-service.js';
import { byPerson, procedureServiceOn } from '../testing/procedure-service.js';
import { followDefinitionSaves } from './definition-changes.js';

async function followed() {
  const db = memoryDatabase();
  const told = vi.fn((_ownerId: string, _saved: unknown): void => undefined);
  const procedureSaved = vi.fn((_ownerId: string): void => undefined);
  const watching = followDefinitionSaves({ store: db.engine, told, procedureSaved });
  await watching.ready;
  return { db, told, procedureSaved, watching };
}

describe('a procedure or an agent saved anywhere', () => {
  it('tells the person\'s open pages which one and its new number, whoever saved it', async () => {
    const { db, told } = await followed();
    await procedureServiceOn(db).save('ann', 'quick-answer', EXAMPLE_PROCEDURE, { by: { kind: 'agent', agent: 'builder', runId: 'run-1' } });
    const agents = agentServiceOn(db);
    await saveAgent(agents, 'bob', { ...(await agents.get('bob', 'research'))!, prompt: 'Look twice.' });

    expect(told.mock.calls).toEqual([
      ['ann', { kind: 'procedure', id: 'quick-answer', number: 1 }],
      ['bob', { kind: 'agent', id: 'research', number: anyOf(Number) }],
    ]);
  });

  it('counts the bench down to its idle run after a procedure is saved, by whatever saved it', async () => {
    const { db, procedureSaved } = await followed();
    const agents = agentServiceOn(db);
    await saveAgent(agents, 'bob', { ...(await agents.get('bob', 'research'))!, prompt: 'Look twice.' });
    expect(procedureSaved).not.toHaveBeenCalled();

    await procedureServiceOn(db).save('ann', 'quick-answer', EXAMPLE_PROCEDURE, { by: byPerson('ann') });
    expect(procedureSaved.mock.calls).toEqual([['ann']]);
  });

  it('says nothing of what was only kept as it stood, and nothing after it is closed', async () => {
    const { db, told, watching } = await followed();
    await db.engine.addDefinitionVersion({ ownerId: 'ann', kind: 'procedure', id: 'old', name: 'a'.repeat(64), at: 'then', by: { kind: 'kept' }, changed: [] }, 3);
    await watching.close();
    await procedureServiceOn(db).save('ann', 'quick-answer', EXAMPLE_PROCEDURE, { by: byPerson('ann') });

    expect(told).not.toHaveBeenCalled();
  });
});
