import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, asked, koala, said } = world;

const at = '2026-12-30T09:00:00.000Z';
const ending = (runId: string, ended: Record<string, unknown> | undefined) => ({ runId, ownerId: 'ada', ...(ended ? { ended: { at: '2026-12-30T09:05:00.000Z', ...ended } } : {}) });

describe('koala runs list', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

  it('lists the last day\'s runs with the agent, when each started and how it ended, or that it has not', async () => {
    answers[onOwn('/turns')] = { turns: [
      { turnId: 'r6', at, agentId: 'koala' }, { turnId: 'r5', at }, { turnId: 'r4', at, agentId: 'koala' },
      { turnId: 'r3', at, agentId: 'koala' }, { turnId: 'r2', at, agentId: 'research' }, { turnId: 'r1', at, agentId: 'koala' },
    ] };
    answers[onOwn('/engine/runs/endings')] = { endings: [
      ending('r1', { how: 'finished' }), ending('r2', { how: 'failed', reason: 'the model did not answer' }),
      ending('r3', { how: 'stopped', by: 'ada@example.com' }), ending('r4', { how: 'revoked', reason: 'you signed out everywhere', revokedBecause: 'signed-out-everywhere' }),
      ending('r5', undefined),
    ] };
    expect(await koala('runs', 'list')).toBe(0);
    expect(asked.at(-1)).toBe(`GET ${onOwn('/engine/runs/endings')}?ids=r6%2Cr5%2Cr4%2Cr3%2Cr2%2Cr1`);
    expect(said).toEqual([
      `r6  koala  started ${at}  not ended`,
      `r5  an agent  started ${at}  not ended`,
      `r4  koala  started ${at}  revoked: you signed out everywhere`,
      `r3  koala  started ${at}  stopped by ada@example.com`,
      `r2  research  started ${at}  failed: the model did not answer`,
      `r1  koala  started ${at}  finished`,
    ]);
    said.length = 0;
    expect(await koala('runs', 'list', '--json')).toBe(0);
    const record = JSON.parse(said.join('\n')) as unknown[];
    expect([record[0], record[4]]).toEqual([
      { id: 'r6', agent: 'koala', startedAt: at },
      { id: 'r2', agent: 'research', startedAt: at, ended: { how: 'failed', reason: 'the model did not answer', at: '2026-12-30T09:05:00.000Z' } },
    ]);
  });

  it('says so when nothing ran, and asks for no endings', async () => {
    answers[onOwn('/turns')] = { turns: [] };
    expect(await koala('runs', 'list')).toBe(0);
    expect(said).toEqual(['Nothing ran there in the last day.']);
    expect(asked.at(-1)).toBe(`GET ${onOwn('/turns')}`);
  });
});
