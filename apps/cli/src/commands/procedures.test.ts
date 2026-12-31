import { beforeEach, describe, expect, it } from 'vitest';
import { saveCliConfig } from '../cli-config.js';
import { koalaWorld, onOwn, SIGN_IN } from '../testing/koala-world.js';

const world = koalaWorld();
const { answers, koala, said } = world;

const summary = { version: '1', describe: 'Reads and answers.', mine: false, ofBuiltIn: true, requires: [] };

describe('koala procedures list', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

  it('lists each by the id it is started by, with whose it is and what it does, and why one cannot be read', async () => {
    answers[onOwn('/procedures')] = {
      procedures: [
        { ...summary, id: 'research', name: 'Research' },
        { ...summary, id: 'delivery', name: 'Delivery', version: '4', mine: true },
        { ...summary, id: 'test-first', name: 'Test first', mine: true, ofBuiltIn: false, describe: 'One agent writes the test,\nanother makes it pass.' },
      ],
      unreadable: [{ id: 'old-one', report: 'node "turn" has no exit' }],
      deleted: [{ id: 'gone', name: 'Gone' }],
    };
    expect(await koala('procedures', 'list')).toBe(0);
    expect(said).toEqual([
      'research  Research, comes with Koala: Reads and answers.',
      'delivery  Delivery, your copy of one that comes with Koala: Reads and answers.',
      'test-first  Test first, yours: One agent writes the test, another makes it pass.',
      'old-one  cannot be read: node "turn" has no exit',
    ]);
    said.length = 0;
    expect(await koala('procedures', 'list', '--json')).toBe(0);
    expect(JSON.parse(said.join('\n'))).toEqual({
      procedures: [
        { id: 'research', name: 'Research', version: '1', describe: 'Reads and answers.', mine: false, ofBuiltIn: true },
        { id: 'delivery', name: 'Delivery', version: '4', describe: 'Reads and answers.', mine: true, ofBuiltIn: true },
        { id: 'test-first', name: 'Test first', version: '1', describe: 'One agent writes the test,\nanother makes it pass.', mine: true, ofBuiltIn: false },
      ],
      unreadable: [{ id: 'old-one', report: 'node "turn" has no exit' }],
    });
  });

  it('says so when there are none', async () => {
    answers[onOwn('/procedures')] = { procedures: [], unreadable: [], deleted: [] };
    expect(await koala('procedures', 'list')).toBe(0);
    expect(said).toEqual(['It has no procedures.']);
  });
});
