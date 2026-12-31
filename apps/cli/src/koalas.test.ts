import { beforeEach, describe, expect, it } from 'vitest';
import { jsonOf } from '@koala/engine-core/testing/cli-root';
import { koalaResourceOf } from '@koala/engine-core/root-client';
import { saveCliConfig } from './cli-config.js';
import { koalaAsked } from './koalas.js';
import { koalaWorld, onOwn, OWN, SIGN_IN } from './testing/koala-world.js';

const world = koalaWorld();
const { answers, asked, bearers, down, sent } = world;

describe('sending something to a Koala', () => {
  beforeEach(() => saveCliConfig(world.folder, SIGN_IN));

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('sends what it is given as JSON with %s, as the person, and reads the answer', async (method) => {
    answers[onOwn('/projects')] = { id: 'p9', name: 'Shop' };
    const { ask } = await koalaAsked(world.io);
    expect(await ask('/projects', { method, body: { name: 'Shop' } })).toEqual({ id: 'p9', name: 'Shop' });
    expect(sent).toEqual([{ asked: `${method} ${onOwn('/projects')}`, type: 'application/json', body: '{"name":"Shop"}' }]);
    expect(bearers.at(-1)!.token).toBe(`Bearer to ${koalaResourceOf(OWN.id)}`);
  });

  it('sends no body, and says it is of no type, when there is nothing to send', async () => {
    answers[onOwn('/engine/runs/r1/cancel')] = { ok: true };
    await (await koalaAsked(world.io)).ask('/engine/runs/r1/cancel', { method: 'POST' });
    expect(sent).toEqual([{ asked: `POST ${onOwn('/engine/runs/r1/cancel')}`, type: null, body: undefined }]);
  });

  it('gives the Koala\'s own words when it refuses, and says when it cannot be reached, sending once either way', async () => {
    const { ask } = await koalaAsked(world.io);
    answers[onOwn('/projects')] = jsonOf(409, { error: 'there is a project named Shop already' });
    await expect(ask('/projects', { method: 'POST', body: { name: 'Shop' } })).rejects.toThrow(`the Koala at ${OWN.url} refused: there is a project named Shop already`);
    expect(asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    down.add(OWN.url);
    await expect(ask('/projects', { method: 'POST', body: { name: 'Shop' } })).rejects.toThrow(`the Koala at ${OWN.url} cannot be reached`);
  });
});
