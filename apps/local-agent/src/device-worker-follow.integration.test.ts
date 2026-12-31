import { temporal } from '@temporalio/proto';
import { io as connect } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { IDLE_POLLS_END_SOON, koalaAnsweringPayloads, temporalBehindTls } from './testing/temporal-world.js';
import { followEngineWorker } from './device-worker-follow.js';
import { createDeviceActivities, deviceQueue, startDeviceWorker, type DeviceWorkerOptions } from './engine-worker.js';
import { MockActivityEnvironment } from '@temporalio/testing';
import { ExternalAgentSessions } from './external-agents.js';
import { IdleGate } from './idle-gate.js';
import { LocalMcpServer } from './local-mcp.js';
import { hostCluster, type MachineHost } from './machine-cluster.js';
import { followedAccess } from './koala-access.js';
import { PersonHides } from './person-hides.js';
import { tokenCheckingFront } from './testing/token-front.js';
import { untilFound, waiting } from '@koala/engine-core/probed';

const world = temporalBehindTls('koala-follow-', IDLE_POLLS_END_SOON);

describe('the machine agent following its Koala for its device worker', () => {
  it('asks Koala over its socket where Temporal is and for the payload keys, then starts the device worker, which polls this machine\'s queue', async () => {
    const asked: string[] = [];
    const { koala, port } = await koalaAnsweringPayloads(world, { at: '/', key: 'follow-payload-key-0123456789abcdef', asked: () => asked.push('machine:payloads') });
    const socket = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
    const gate = new IdleGate();
    const sessions = new ExternalAgentSessions({ rootDir: world.rootDir, launches: {}, mcp: new LocalMcpServer({ log: () => undefined }), gate });
    const handed: DeviceWorkerOptions[] = [];
    const noKoalaK3s: MachineHost = { ...hostCluster(async () => undefined), exists: async () => false };
    const host = followEngineWorker(socket, { deviceId: 'follow-desk', rootDir: world.rootDir } as never, { url: `http://127.0.0.1:${port}`, resource: 'urn:koala:instance:follow', access: followedAccess({ token: async () => 'koala-token', freshToken: async () => 'koala-token', renewsAt: () => Date.now() + 60 * 60 * 1000 }) }, sessions, gate, noKoalaK3s, new PersonHides(), (options) => { handed.push(options); return startDeviceWorker(options); });
    expect(host).toBeDefined();

    const pollers = async () => (await world.env.client.workflowService.describeTaskQueue({
      namespace: 'default', taskQueue: { name: deviceQueue('follow-desk') }, taskQueueType: temporal.api.enums.v1.TaskQueueType.TASK_QUEUE_TYPE_ACTIVITY,
    })).pollers ?? [];
    while ((await pollers()).length === 0) await new Promise((done) => setTimeout(done, 100));
    expect(asked).toEqual(['machine:payloads']);
    const { MachineClusterActivity } = createDeviceActivities(handed[0]!);
    const activity = new MockActivityEnvironment();
    expect(await activity.run(MachineClusterActivity, { kind: 'stop' as const })).toEqual({ state: 'absent' });
    await expect(activity.run(MachineClusterActivity, { kind: 'start' as const })).rejects.toThrow(/k3s is not installed on this machine/);

    await host!.stop();
    socket.close();
    await new Promise<void>((done) => { void koala.close(() => done()); });
  });

  const followingThrough = async (deviceId: string, tokens: { token: () => string; fresh: () => string }) => {
    const front = await tokenCheckingFront(world);
    const { koala, port } = await koalaAnsweringPayloads(world, { at: '/', key: `${deviceId}-payload-key-0123456789abcdef`, temporalAt: front.address });
    const socket = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'] });
    const gate = new IdleGate();
    const sessions = new ExternalAgentSessions({ rootDir: world.rootDir, launches: {}, mcp: new LocalMcpServer({ log: () => undefined }), gate });
    const access = followedAccess({ token: async () => tokens.token(), freshToken: async () => tokens.fresh(), renewsAt: () => Date.now() + 60 * 60 * 1000 });
    const noKoalaK3s: MachineHost = { ...hostCluster(async () => undefined), exists: async () => false };
    const started: string[] = [];
    const host = followEngineWorker(socket, { deviceId, rootDir: world.rootDir } as never, { url: `http://127.0.0.1:${port}`, resource: `urn:koala:instance:${deviceId}`, access }, sessions, gate, noKoalaK3s, new PersonHides(), (options) => { started.push(options.token); return startDeviceWorker(options); })!;
    const end = async () => {
      await host.stop();
      socket.close();
      await front.close();
      await new Promise<void>((done) => { void koala.close(() => done()); });
    };
    return { front, access, host, started, end };
  };

  it('keeps polling once the token it started with ends, handed the fresh one the machine took when root went away and came back', async () => {
    const { front, access, host, end } = await followingThrough('back-desk', { token: () => 'token-1', fresh: () => 'token-2' });
    try {
      await untilFound('a poll with the first token', async () => (front.polls().includes('token-1') ? true : waiting('no poll yet')));
      const fingerprint = host.fingerprint;
      await access.freshToken('urn:koala:instance:back-desk');
      front.end('token-1');
      await untilFound('a poll with the fresh token', async () => (front.polls().includes('token-2') ? true : waiting(`polls so far carried ${front.polls().join(', ')}`)), async () => (host.fingerprint === fingerprint ? undefined : 'the worker it had stopped'));
      expect(host.fingerprint).toBe(fingerprint);
      expect(front.polls().slice(front.polls().indexOf('token-2'))).not.toContain('token-1');
    } finally {
      await end();
    }
  });

  it('starts a fresh worker with a fresh token, with no word from its Koala, once the one it had failed because its token ended', async () => {
    let token = 'token-1';
    const { front, started, end } = await followingThrough('failed-desk', { token: () => token, fresh: () => token });
    try {
      await untilFound('a poll with the first token', async () => (front.polls().includes('token-1') ? true : waiting('no poll yet')));
      token = 'token-2';
      front.end('token-1');
      await untilFound('a poll from a fresh worker with the fresh token', async () => (front.polls().includes('token-2') ? true : waiting(`polls so far carried ${front.polls().join(', ')}`)));
      expect(started).toEqual(['token-1', 'token-2']);
    } finally {
      await end();
    }
  });

  it('follows nothing on a machine that has not joined, having no device', () => {
    const gate = new IdleGate();
    const socket = connect('http://127.0.0.1:1', { autoConnect: false });
    const sessions = new ExternalAgentSessions({ rootDir: world.rootDir, launches: {}, mcp: new LocalMcpServer({ log: () => undefined }), gate });
    expect(followEngineWorker(socket, { rootDir: world.rootDir } as never, { url: 'http://127.0.0.1:1', resource: 'urn:koala:instance:follow', access: followedAccess({ token: async () => '', freshToken: async () => '', renewsAt: () => undefined }) }, sessions, gate, hostCluster(async () => undefined), new PersonHides(), startDeviceWorker)).toBeUndefined();
  });
});
