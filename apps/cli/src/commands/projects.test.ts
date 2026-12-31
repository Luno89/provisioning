import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, koala, said } = world;

describe('koala projects list', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

  it('lists each with its id and how it is, and no state where the person does not see its builds', async () => {
    answers[onOwn('/projects')] = [
      { id: 'p1', name: 'Shop', status: 'build-failed', reason: 'npm test failed', ownerId: 'ada', can: ['see', 'change'] },
      { id: 'p2', name: 'Blog', status: 'no-build', reason: '', can: ['see'] },
      { id: 'p3', name: 'Theirs', can: ['see'] },
    ];
    expect(await koala('projects', 'list')).toBe(0);
    expect(said).toEqual(['p1  Shop  build failed: npm test failed', 'p2  Blog  no build', 'p3  Theirs']);
    said.length = 0;
    expect(await koala('projects', 'list', '--json')).toBe(0);
    expect(JSON.parse(said.join('\n'))).toEqual([
      { id: 'p1', name: 'Shop', status: 'build-failed', reason: 'npm test failed', can: ['see', 'change'] },
      { id: 'p2', name: 'Blog', status: 'no-build', reason: '', can: ['see'] },
      { id: 'p3', name: 'Theirs', can: ['see'] },
    ]);
  });

  it('says so when there are none', async () => {
    answers[onOwn('/projects')] = [];
    expect(await koala('projects', 'list')).toBe(0);
    expect(said).toEqual(['You are on no projects there.']);
  });
});
