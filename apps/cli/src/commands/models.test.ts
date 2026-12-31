import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, koala, said } = world;

describe('koala models list', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

  it('lists its models, the default marked, with why one cannot chat', async () => {
    answers[onOwn('/models')] = [{ id: 'dep:d1', name: 'chat', model: 'qwen-27b', source: 'deployment' }, { id: 'e1', name: 'far', model: 'big', source: 'endpoint', chatProblem: 'it calls no tools' }];
    answers[onOwn('/models/default')] = { defaultModelId: 'dep:d1', globalModelOverride: false };
    expect(await koala('models', 'list')).toBe(0);
    expect(said).toEqual(['* chat  qwen-27b', '  far  big  cannot chat: it calls no tools']);
  });

  it('says so when there are none', async () => {
    Object.assign(answers, { [onOwn('/models')]: [], [onOwn('/models/default')]: { defaultModelId: null } });
    expect(await koala('models', 'list')).toBe(0);
    expect(said).toEqual(['It has no models yet.']);
  });
});
