import { EVERY_ACTIVITY, interceptorsOf, untilPolling, watchedRun } from '@koala/engine-core/testing/temporal';
import type { BlobReach } from '@koala/engine-core/payloads';
import { describe, expect, it } from 'vitest';
import { createDeviceActivities, deviceQueue, startDeviceWorker } from './engine-worker.js';
import { IdleGate } from './idle-gate.js';
import { IDLE_POLLS_END_SOON, temporalBehindTls } from './testing/temporal-world.js';
import { tokenCheckingFront, type TokenFront } from './testing/token-front.js';
import { untilFound, waiting } from '@koala/engine-core/probed';

const world = temporalBehindTls('koala-device-boot-', IDLE_POLLS_END_SOON);

const kept = new Map<string, Uint8Array>();
const blobs: BlobReach = {
  async put(stored) { for (const blob of stored) kept.set(blob.id, blob.data); },
  async get(ids) { return new Map(ids.filter((id) => kept.has(id)).map((id) => [id, kept.get(id)!])); },
};

describe('the device worker, started as the machine agent starts it', () => {
  it('connects with the machine\'s token, polls its own device queue for every device activity, says it is ready and stops when told', async () => {
    const said: string[] = [];
    const worker = await startDeviceWorker({
      rootDir: world.rootDir,
      deviceId: 'boot-desk',
      hides: async () => [],
      address: world.front.address,
      tls: { ca: world.certificates.ca, serverName: world.certificates.serverName },
      token: 'device-token',
      payloads: { ring: { current: 'device-boot-payload-key-0123456789abcdef' }, blobs },
      gate: new IdleGate(),
      onReady: (queue) => said.push(queue),
      say: (line) => said.push(line),
    });
    const { running, ended } = watchedRun(worker);
    await untilPolling(world.env.client, { queue: deviceQueue('boot-desk'), ended });
    expect(said).toEqual(['device-boot-desk']);
    expect([...(worker.options.activities as unknown as Map<string, unknown>).keys()].sort()).toEqual(Object.keys(createDeviceActivities({ rootDir: world.rootDir, deviceId: 'boot-desk', hides: async () => [] })).sort());
    expect(interceptorsOf(worker), 'each activity heartbeats, is traced, carries whose work it is, has its programs killed when cancelled and its failure classified; a machine reads no deleting marks').toEqual(EVERY_ACTIVITY);
    worker.shutdown();
    await running;
    expect(worker.getState()).toBe('STOPPED');
  });

  const handedAFreshToken = async (deviceId: string, before: (front: TokenFront, gone: () => Promise<string | undefined>) => Promise<void>) => {
    const front = await tokenCheckingFront(world);
    const worker = await startDeviceWorker({
      rootDir: world.rootDir,
      deviceId,
      hides: async () => [],
      address: front.address,
      tls: { ca: world.certificates.ca, serverName: world.certificates.serverName },
      token: 'token-1',
      payloads: { ring: { current: `${deviceId}-payload-key-0123456789abcdef` }, blobs },
      gate: new IdleGate(),
      say: () => undefined,
    });
    const { running, ended } = watchedRun(worker);
    const gone = async () => ended() ?? (worker.getState() === 'FAILED' ? 'the worker failed' : undefined);
    try {
      await untilFound('a poll with the first token', async () => (front.polls().includes('token-1') ? true : waiting('no poll yet')), gone);
      await before(front, gone);
      await worker.setToken('token-2');
      front.end('token-1');
      await untilFound('a poll with the fresh token', async () => (front.polls().includes('token-2') ? true : waiting(`polls so far carried ${front.polls().join(', ')}`)), gone);
      expect(worker.getState()).toBe('RUNNING');
      return front.connections();
    } finally {
      if (worker.getState() === 'RUNNING') worker.shutdown();
      await front.close();
      if (worker.getState() !== 'FAILED') await running;
    }
  };

  it('keeps polling its queue with the fresh token it is handed once the one it started with ends', async () => {
    expect(await handedAFreshToken('fresh-desk', async () => undefined)).toBe(1);
  });

  it('takes the fresh token it is handed on the connection it opens again, as after its Koala restarted', async () => {
    expect(await handedAFreshToken('again-desk', async (front, gone) => {
      front.cut();
      await untilFound('a poll on a second connection', async () => (front.connections() > 1 ? true : waiting('it has not connected again yet')), gone);
    })).toBeGreaterThan(1);
  });
});
