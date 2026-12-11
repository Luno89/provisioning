import { describe, expect, it, vi } from 'vitest';
import { testKeyEnv } from '../platform/testing/keys.js';

const world = vi.hoisted(() => ({ closed: 0, refusal: undefined as Error | undefined, setUp: [] as string[] }));

vi.mock('@koala/engine-core/temporal-dial', async () => (await import('../platform/testing/temporal-dial.js')).dialStandIn);
vi.mock('@koala/engine-core/temporal', async () => (await import('../platform/testing/temporal-dial.js')).connectingWith(async () => ({ close: async () => { world.closed += 1; } })));
vi.mock('@koala/engine-core/temporal-setup', async (actual) => ({
  ...(await actual<typeof import('@koala/engine-core/temporal-setup')>()),
  setUpTemporal: async (_connection: unknown, namespace: string) => {
    if (world.refusal) throw world.refusal;
    world.setUp.push(namespace);
  },
}));

const { setUpTemporalFromSettings } = await import('./temporal-setup.js');

const env = { ...testKeyEnv('temporal-setup'), TEMPORAL_CONNECTION_ADDRESS: 'temporal.test:7233', TEMPORAL_NAMESPACE: 'koala', TEMPORAL_TLS_CA: '/nowhere/ca.pem' };

describe('setting Temporal up as its Job does', () => {
  it('sets up the namespace it was given, closes its connection and says the namespace is ready', async () => {
    Object.assign(world, { closed: 0, refusal: undefined, setUp: [] });
    const said: string[] = [];
    await setUpTemporalFromSettings(env, (line) => said.push(line));
    expect(world.setUp).toEqual(['koala']);
    expect(world.closed).toBe(1);
    expect(said.at(-1)).toBe('[setup] Temporal\'s namespace koala is set up with the search attributes Koala uses');
  });

  it('closes its connection when Temporal refuses the setup, and fails with Temporal\'s reason rather than saying it is set up', async () => {
    Object.assign(world, { closed: 0, refusal: new Error('namespace koala: permission denied'), setUp: [] });
    const said: string[] = [];
    await expect(setUpTemporalFromSettings(env, (line) => said.push(line))).rejects.toThrow('namespace koala: permission denied');
    expect(world.closed).toBe(1);
    expect(said.some((line) => line.includes('is set up'))).toBe(false);
  });

  it('stops before reaching Temporal when its settings are missing, naming them', async () => {
    Object.assign(world, { closed: 0, refusal: undefined, setUp: [] });
    await expect(setUpTemporalFromSettings({}, () => undefined)).rejects.toThrow(/TEMPORAL_CONNECTION_ADDRESS/);
    expect(world.setUp).toEqual([]);
  });
});
