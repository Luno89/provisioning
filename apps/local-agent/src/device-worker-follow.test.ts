import { describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import { followEngineWorker } from './device-worker-follow.js';
import type { DeviceWorker, DeviceWorkerOptions } from './engine-worker.js';
import { ExternalAgentSessions } from './external-agents.js';
import { IdleGate } from './idle-gate.js';
import { hostCluster } from './machine-cluster.js';
import type { EngineSettings } from './remote-blobs.js';
import { followedAccess } from './koala-access.js';
import { PersonHides } from './person-hides.js';

const socket = { on: () => undefined } as unknown as Socket;
const koalaAccess = () => followedAccess({ token: async () => 'koala-token', freshToken: async () => 'koala-token-2', renewsAt: () => Date.now() + 60 * 60 * 1000 });
const temporal = { address: '100.64.0.1:30322', namespace: 'default', ca: 'the-ca', serverName: 'temporal.koala' };
const settings = (more: Partial<EngineSettings> = {}): EngineSettings => ({ ring: { current: 'payload-key-0123456789abcdef' } as never, temporal, ...more });

const following = () => {
  const handed: DeviceWorkerOptions[] = [];
  const tokens: string[] = [];
  const access = koalaAccess();
  const gate = new IdleGate();
  const sessions = new ExternalAgentSessions({ rootDir: '/home/person/koala', launches: {}, gate });
  const hides = new PersonHides();
  hides.asking().told(['~/clients']);
  let ended: () => void = () => undefined;
  const worker = { run: () => new Promise<void>((resolve) => { ended = resolve; }), shutdown: () => ended(), getState: () => 'RUNNING', setToken: async (token: string) => { tokens.push(token); }, untilFailed: () => new Promise<void>(() => undefined) } as unknown as DeviceWorker;
  const host = followEngineWorker(socket, { deviceId: 'desk', rootDir: '/home/person/koala' } as never, { url: 'http://koala.test', resource: 'urn:koala:instance:desk', access }, sessions, gate, hostCluster(async () => undefined), hides, async (options) => { handed.push(options); return worker; });
  return { host: host!, handed, tokens, access };
};

describe('starting the device worker from what Koala answers', () => {
  it('starts it for this machine\'s device at the Temporal Koala names, over its TLS, with the token root gave for this Koala', async () => {
    const { host, handed } = following();
    await host.connected(async () => settings());
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({ deviceId: 'desk', rootDir: '/home/person/koala', address: '100.64.0.1:30322', namespace: 'default', tls: { ca: 'the-ca', serverName: 'temporal.koala' }, token: 'koala-token' });
    expect(await handed[0]!.hides()).toEqual(['~/clients']);
    expect(host.fingerprint).toBeDefined();
    await host.stop();
  });

  it('hands the running worker each fresh token the machine takes for its Koala, as when it connects to its Koala again after root came back', async () => {
    const { host, tokens, access } = following();
    await host.connected(async () => settings());
    expect(tokens).toEqual([]);
    await access.freshToken('urn:koala:instance:desk');
    await new Promise((settled) => setImmediate(settled));
    expect(tokens).toEqual(['koala-token-2']);
    await host.stop();
  });

  it('starts nothing when Koala names no Temporal for this machine', async () => {
    const { host, handed } = following();
    await host.connected(async () => settings({ temporal: undefined }));
    expect(handed).toEqual([]);
    expect(host.fingerprint).toBeUndefined();
    await host.stop();
  });
});
