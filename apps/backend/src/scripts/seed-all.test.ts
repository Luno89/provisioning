import { describe, expect, it, vi } from 'vitest';
import { memoryDatabase } from '../platform/testing/memory-database.js';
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
});
