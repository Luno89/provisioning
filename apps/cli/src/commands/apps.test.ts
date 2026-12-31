import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, koala, said } = world;

describe('koala apps list', () => {
  beforeEach(async () => {
    await saveCliConfig(world.folder, SIGN_IN);
    answers[onOwn('/deployments')] = [
      { id: 'd1', name: 'chat', appType: 'tabbyapi', status: 'running', localExposureUrl: 'https://chat.ada.test', appAdminPassword: 'hunter2' },
      { id: 'd2', name: 'shop', appType: 'odoo', status: 'failed', failure: 'its image could not be pulled' },
    ];
  });

  it('lists its apps with how each is, where it opens, and never a password', async () => {
    await koala('apps', 'list');
    expect(said).toEqual(['chat  tabbyapi  running  https://chat.ada.test', 'shop  odoo  failed: its image could not be pulled']);
    said.length = 0;
    await koala('apps', 'list', '--json');
    expect(said.join()).not.toContain('hunter2');
    expect(JSON.parse(said.join('\n'))).toMatchObject([{ id: 'd1', name: 'chat', status: 'running' }, { id: 'd2', failure: 'its image could not be pulled' }]);
  });

  it('says so when there are none', async () => {
    answers[onOwn('/deployments')] = [];
    expect(await koala('apps', 'list')).toBe(0);
    expect(said).toEqual(['No apps are deployed there.']);
  });
});
