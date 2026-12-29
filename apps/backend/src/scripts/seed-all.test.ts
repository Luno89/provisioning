import { describe, expect, it, vi } from 'vitest';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { EXAMPLE_PROCEDURE } from '@koala/agent-engine/procedure';
import { seededPersonas } from '../extensions/seeds.js';
import { seedAll } from './seed-all.js';

describe('the seed step\'s migrations', () => {
  it('runs each once, by its name: a second seed asks none of them again and counts nothing they changed', async () => {
    const db = memoryDatabase();
    const dated = vi.spyOn(db.engine, 'dateRunReads').mockResolvedValue(3);
    const first = await seedAll(db);
    expect(first.runReadsDated).toBe(3);
    const second = await seedAll(db);
    expect(dated).toHaveBeenCalledTimes(1);
    expect(second.runReadsDated).toBe(0);
  });

  it('keeps every procedure and agent already there as the version it has now, once, so the first change to it has something to be compared with', async () => {
    const db = memoryDatabase();
    await db.accounts.saveUser({ id: 'ann', email: 'ann@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-01-01T00:00:00.000Z' });
    await db.engine.saveProcedure({ id: 'quick-answer', ownerId: 'ann', version: '4', source: JSON.stringify(EXAMPLE_PROCEDURE), updatedAt: 'then' });
    const research = seededPersonas().find((agent) => agent.slug === 'research')!;
    await db.engine.saveEnginePersona({ ...research, ownerId: 'ann', version: '7', prompt: 'Look twice.' });
    await db.engine.saveToolGrant({ ownerId: 'ann', agent: 'koala', tool: 'read_file', revoked: true, grantedAt: 'then' });

    expect(await seedAll(db)).toMatchObject({ versionsKept: 3 });

    const kept = (kind: 'procedure' | 'agent', id: string) => db.engine.getDefinitionVersions('ann', kind, id);
    expect(await kept('procedure', 'quick-answer')).toMatchObject([{ number: 4, by: { kind: 'kept' } }]);
    expect(await kept('agent', 'research')).toMatchObject([{ number: 7, by: { kind: 'kept' } }]);
    expect(await kept('agent', 'koala')).toMatchObject([{ by: { kind: 'kept' } }]);
    expect(await kept('agent', 'executor')).toEqual([]);
    expect(await seedAll(db)).toMatchObject({ versionsKept: 0 });
  });
});
