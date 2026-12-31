import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, koala, said } = world;

const updatedAt = '2026-12-30T09:00:00.000Z';

describe('koala chat list', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

  it('lists each chat by its id, with its title, when it last changed, and which is being answered', async () => {
    answers[onOwn('/conversations')] = [
      { id: 'c2', title: 'Plan the trip', updatedAt, messageCount: 3, liveTurn: { runId: 'r1', startedAt: updatedAt } },
      { id: 'c1', title: '', updatedAt, messageCount: 0, projectId: 'p1' },
    ];
    expect(await koala('chat', 'list')).toBe(0);
    expect(said).toEqual([`c2  Plan the trip  changed ${updatedAt}, being answered now`, `c1  no title yet  changed ${updatedAt}`]);
    said.length = 0;
    expect(await koala('chat', 'list', '--json')).toBe(0);
    expect(JSON.parse(said.join('\n'))).toEqual([
      { id: 'c2', title: 'Plan the trip', updatedAt, messages: 3, run: 'r1' },
      { id: 'c1', title: '', updatedAt, messages: 0, project: 'p1' },
    ]);
  });

  it('says so when there are none', async () => {
    answers[onOwn('/conversations')] = [];
    expect(await koala('chat', 'list')).toBe(0);
    expect(said).toEqual(['You have no chats there yet.']);
  });
});
