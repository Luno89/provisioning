import { io as connect, type Socket } from 'socket.io-client';
import { afterEach } from 'vitest';
import type { MachineAccountsDeps } from '../services/MachineAccounts.js';
import { MachineService, type MachineDeps } from '../services/MachineService.js';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server as SocketServer } from 'socket.io';
import { wireSockets, type SocketsWiringDeps } from '../wiring/sockets.js';
import { testPayloadBlobs } from '../../platform/lib/test-database.js';
import type { Database, Principal, UserMetadata } from '../../platform/index.js';
import type { Claim } from '../../platform/lib/permissions.js';
import { generateIdentityKey, identityKeysFrom } from '../../instances/lib/identity-token.js';
import { heardSecurity } from '../../accounts/testing/security.js';
import { machineAccessAt, machineAccessCheckedAt } from '../../instances/testing/registration-code.js';
import { wirePresence } from '../../projects/wiring/presence.js';
import { testKeys } from '../../platform/testing/keys.js';

const BROWSER_KEYS = testKeys('browser-sockets');

type SocketAuth = SocketsWiringDeps['auth'];

export function socketAuth(over: { signedIn?: (cookie: string | undefined) => Awaited<ReturnType<SocketAuth['sessionOf']>> } = {}): SocketAuth {
  return {
    sessionOf: async (req) => over.signedIn?.(req.headers.cookie),
    sessionHandle: (_req, _res, next) => { next(); },
  };
}

export function agentSockets(given: Pick<SocketsWiringDeps, 'io' | 'db' | 'machines' | 'payloadKey' | 'dataKey'> & Partial<SocketsWiringDeps>, ownerId = 'owner-1'): SocketsWiringDeps {
  return {
    role: { role: 'instance', instance: { id: 'inst-1', ownerId, rootUrl: 'http://root.test' } },
    payloadBlobs: testPayloadBlobs().blobs,
    auth: socketAuth(),
    sessionSockets: { track: () => undefined, forget: () => undefined, follow: () => undefined, renewed: () => 0 },
    clusters: {} as never,
    apps: {} as never,
    telemetry: { relay: async () => ({ ok: true }) } as never,
    presence: wirePresence({ db: given.db, io: given.io }),
    ...given,
  };
}

export async function servedAgentSockets(given: Omit<Parameters<typeof agentSockets>[0], 'io'>): Promise<{ io: SocketServer; url: string; close(): Promise<void> }> {
  const server = http.createServer();
  const io = new SocketServer(server);
  wireSockets(agentSockets({ io, ...given }));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    io,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      await io.close();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export async function servedBrowserSockets(
  db: Parameters<typeof agentSockets>[0]['db'] & Pick<Database, 'machines'>,
  signedIn: (cookie: string | undefined) => Awaited<ReturnType<SocketAuth['sessionOf']>>,
  ownerId: string,
  closers: Array<() => Promise<void> | void>,
  seen: Partial<Pick<SocketsWiringDeps, 'clusters' | 'apps' | 'sessionSockets'>> = {},
): Promise<{ io: SocketServer; url: string }> {
  const served = await servedAgentSockets({
    db, payloadKey: BROWSER_KEYS.payload, dataKey: BROWSER_KEYS.data,
    ...(seen.sessionSockets ? { sessionSockets: seen.sessionSockets } : {}),
    role: { role: 'instance', instance: { id: 'inst-1', ownerId, rootUrl: 'http://root.test' } },
    auth: socketAuth({ signedIn }),
    machines: onlineMachines(db.machines),
    clusters: seen.clusters ?? ({ access: {}, getById: async () => undefined } as never),
    apps: seen.apps ?? ({ getById: async () => undefined } as never),
  });
  closers.push(served.close);
  return { io: served.io, url: served.url };
}

const signedInAs = (id: string, ...claims: Claim[]): { user: UserMetadata; principal: Principal } => ({
  user: { id, email: `${id}@koala.test`, twoFactorEnabled: false, emailVerified: true, createdAt: 'then' },
  principal: { kind: 'person', id, claims: [{ role: 'person' }, ...claims] },
});

export const peopleOfTwoProjects = (disRoleOnP1: string): Record<string, ReturnType<typeof signedInAs>> => ({
  'session=ann': signedInAs('ann', { role: 'instance-owner' }),
  'session=bo': signedInAs('bo', { role: 'collaborator', project: 'p1' }),
  'session=cy': signedInAs('cy', { role: 'collaborator', project: 'p2' }),
  'session=di': signedInAs('di', { role: 'collaborator', project: 'p1', as: disRoleOnP1 }),
});

export const signedInAmong = (people: ReturnType<typeof peopleOfTwoProjects>) => (cookie: string | undefined): Awaited<ReturnType<SocketAuth['sessionOf']>> => {
  const held = cookie ? people[cookie] : undefined;
  return held ? { ...held, sessionId: `${held.user.id}-session`, sessionAt: 0 } : undefined;
};

export interface AgentAccess {
  machineTokens: NonNullable<SocketsWiringDeps['machineTokens']>;
  token(deviceId: string, lifetime?: { seconds: number }): Promise<string>;
}

export async function agentAccess(db: Pick<Database, 'instances' | 'accounts' | 'machines'>, koala: { id: string; ownerId: string } = { id: 'inst-1', ownerId: 'owner-1' }): Promise<AgentAccess> {
  const root = { url: 'http://127.0.0.1:1', signing: identityKeysFrom(generateIdentityKey()) };
  await db.instances.saveInstance({ id: koala.id, ownerId: koala.ownerId, url: `http://${koala.id}.test`, createdAt: 'then', updatedAt: 'then', status: 'ready' });
  return {
    machineTokens: machineAccessCheckedAt(root, koala.id, () => Date.now()),
    token: (deviceId, lifetime) => machineAccessAt(db, root, { deviceId, koala: koala.id }, lifetime),
  };
}

export function closedAfterEach(): Array<() => Promise<void> | void> {
  const closers: Array<() => Promise<void> | void> = [];
  afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
  return closers;
}

export async function connectedSocket(url: string, closers: Array<() => Promise<void> | void>, auth?: Record<string, unknown>): Promise<Socket> {
  const socket = connect(url, { ...(auth ? { auth } : {}), transports: ['websocket'], reconnection: false, forceNew: true });
  closers.push(async () => { socket.close(); });
  await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('connect_error', reject); });
  return socket;
}

export async function browserSocket(url: string, cookie: string, closers: Array<() => Promise<void> | void>): Promise<Socket> {
  const socket = connect(url, { extraHeaders: { cookie }, transports: ['websocket'], reconnection: false, forceNew: true });
  closers.push(async () => { socket.close(); });
  await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('connect_error', reject); });
  return socket;
}

export interface Hearing<T> {
  said: T[];
  saidTimes(count: number): Promise<T[]>;
}

export function hearing<T>(socket: Socket, event: string): Hearing<T> {
  const said: T[] = [];
  const looks = new Set<() => void>();
  socket.on(event, (value: T) => {
    said.push(value);
    for (const look of [...looks]) look();
  });
  return {
    said,
    saidTimes: (count) => new Promise<T[]>((resolve, reject) => {
      const done = (): void => {
        looks.delete(look);
        socket.off('disconnect', gone);
        socket.off('connect_error', refused);
      };
      const look = (): void => {
        if (said.length < count) return;
        done();
        resolve([...said]);
      };
      const ended = (how: string): void => {
        done();
        reject(new Error(`${how} after ${said.length} of the ${count} ${event} the test waits for, so no more can come`));
      };
      const gone = (reason: string): void => ended(`the connection closed (${reason})`);
      const refused = (err: Error): void => ended(`the connection was refused (${err.message})`);
      looks.add(look);
      socket.on('disconnect', gone);
      socket.on('connect_error', refused);
      look();
    }),
  };
}

export async function until<T>(look: () => T | undefined | Promise<T | undefined>): Promise<T> {
  for (;;) {
    const found = await look();
    if (found !== undefined) return found;
    await new Promise((done) => setTimeout(done, 20));
  }
}

export async function untilWhile<T>(going: Promise<unknown>, look: () => T | undefined | Promise<T | undefined>): Promise<T> {
  let ended: string | undefined;
  going.then((end) => { ended = `ended ${String(end)}`; }, (err: Error) => { ended = `failed: ${err.message}`; });
  return until(async () => {
    const found = await look();
    if (found === undefined && ended) throw new Error(`what the test waits for can no longer come: it ${ended}`);
    return found;
  });
}

export function quietAccountSides(rootUrl = 'http://root.test', meshHeld: string[] = []): Pick<MachineAccountsDeps, 'settings' | 'mesh' | 'koala' | 'followers' | 'toOwner' | 'toMachines' | 'security'> {
  return {
    security: heardSecurity().security,
    settings: { url: rootUrl, meshLoginServer: 'https://mesh.test' },
    mesh: { createPreAuthKey: async () => ({ key: 'hskey' }), removeNode: async () => undefined, meshAddresses: async () => meshHeld },
    koala: { of: async () => undefined, machineAddress: async () => undefined },
    followers: { joined: async () => undefined, removed: async () => undefined, changed: async () => undefined },
    toOwner: { machinesChanged: () => undefined },
    toMachines: { removed: () => false, koala: () => false, online: () => false },
  };
}

export function onlineMachines(store: MachineDeps['store'], over: Pick<MachineDeps, 'bundle' | 'clusters'> = {}): MachineService {
  return new MachineService({
    store,
    devices: { status: () => ({ online: true }) } as never,
    accounts: { createJoinCode: async () => { throw new Error('not used'); }, remove: async () => false },
    projects: { register: async () => { throw new Error('not used'); }, keptOnlyOn: async () => { throw new Error('not used'); } },
    ...over,
  });
}
