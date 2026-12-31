import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';
import http2 from 'node:http2';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Client, Connection } from '@temporalio/client';
import { NativeConnection } from '@temporalio/worker';
import { connectionTo } from '@koala/engine-core/testing/temporal';
import { Context } from '@temporalio/activity';
import type { BlobReach } from '@koala/engine-core/payloads';
import { connectTemporal, createClient, createWorker } from '@koala/engine-core/temporal';
import { untilTemporalSetUp } from '@koala/engine-core/temporal-setup';
import { bundled, freshNamespace, temporalTestEnvironment, type TestTemporal } from '../../workflows/testing/temporal-test-env.js';
import { testPayloadBlobs } from '../../platform/lib/test-database.js';
import { MachineTemporalGateway } from './MachineTemporalGateway.js';
import { frame, TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES } from '../lib/temporal-gateway.js';
import { temporalApiKey, temporalJwks } from '@koala/engine-core/temporal-auth';
import { askMachine } from '../testing/MachineTemporalGateway.fixture-workflow.js';
import { testWorker } from '../../workflows/testing/test-worker.js';

let env: TestTemporal;
let gateway: MachineTemporalGateway;
let address = '';
const refusals: string[] = [];
const { blobs, stored } = testPayloadBlobs();
const PAYLOAD_KEY = 'p'.repeat(64);
const TEMPORAL_KEY = 'machine-gateway-temporal-key';
const handedBlobs = new Set<string>();
const upstreamAuth: (string | undefined)[] = [];
let relay: http2.Http2Server;
let relayed: http2.ClientHttp2Session;
const TLS_DIR = dirname(inject('temporalCa'));
const CA = readFileSync(join(TLS_DIR, 'ca.crt'));
const overTls = { serverRootCACertificate: CA, serverNameOverride: 'temporal' };

const withoutPseudo = (headers: http2.IncomingHttpHeaders, keep: string[] = []) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith(':') || keep.includes(name)));

async function recordingRelay(to: string): Promise<string> {
  relayed = http2.connect(`http://${to}`);
  relay = http2.createServer();
  relay.on('stream', (stream, headers) => {
    upstreamAuth.push(headers.authorization);
    const up = relayed.request(withoutPseudo(headers, [':method', ':path']));
    let trailers: http2.OutgoingHttpHeaders = {};
    up.on('trailers', (ended: http2.IncomingHttpHeaders) => { trailers = withoutPseudo(ended); });
    up.on('response', (answered) => {
      if (answered['grpc-status'] !== undefined) return stream.respond(withoutPseudo(answered, [':status']), { endStream: true });
      stream.respond(withoutPseudo(answered, [':status']), { waitForTrailers: true });
      stream.once('wantTrailers', () => stream.sendTrailers(trailers));
      up.pipe(stream);
    });
    stream.pipe(up);
    stream.on('close', () => { if (!up.closed) up.close(http2.constants.NGHTTP2_CANCEL); });
  });
  return new Promise((done) => relay.listen(0, '127.0.0.1', () => done(`127.0.0.1:${(relay.address() as { port: number }).port}`)));
}
const asDevice = (deviceId: string): BlobReach => ({
  put: async (stored) => { await blobs.putFrom(deviceId, stored); for (const blob of stored) handedBlobs.add(blob.id); },
  get: (ids) => blobs.getHanded(deviceId, ids),
});

const gatewayOver = (upstream: string, namespace: string): MachineTemporalGateway => new MachineTemporalGateway({
  upstream,
  upstreamKey: temporalApiKey(TEMPORAL_KEY, { subject: 'koala-machine-gateway', namespace, role: 'write' }),
  namespace,
  keys: () => ['the-key'],
  admit: async (token) => {
    const deviceId = ({ 'token-d1': 'd1', 'token-d2': 'd2' } as Record<string, string>)[token];
    return deviceId ? { device: { id: deviceId }, until: Number.MAX_SAFE_INTEGER } : 'Unauthorized: the machine\'s token could not be checked: not root\'s';
  },
  handed: async (workflowId, deviceId) => {
    for (const blob of await stored()) if (blob.workflowId === workflowId) handedBlobs.add(blob.id);
    await blobs.handTo(workflowId, deviceId);
  },
  log: (line) => refusals.push(line),
  tls: { cert: readFileSync(join(TLS_DIR, 'server.crt')), key: readFileSync(join(TLS_DIR, 'server.key')) },
});

beforeAll(async () => {
  env = await temporalTestEnvironment();
  gateway = gatewayOver(await recordingRelay(env.address), env.namespace ?? 'default');
  address = `127.0.0.1:${await gateway.listen(0, '127.0.0.1')}`;
});

afterAll(async () => {
  await gateway?.close();
  relayed?.close();
  await new Promise((done) => (relay ? relay.close(done) : done(undefined)));
  await env?.teardown();
});

const machineAt = (at: string, token: string) => connectTemporal({ address: at, tls: { ca: CA, serverName: 'temporal' }, auth: { bearer: token } }, 'worker');

const asMachine = (token: string) => machineAt(address, token);

const refusedWith = async (attempt: Promise<unknown>, said: RegExp) => {
  const err = await attempt.then(() => undefined, (failure: unknown) => failure);
  const chain: string[] = [];
  for (let at = err as { message?: string; details?: string; cause?: unknown } | undefined; at; at = at.cause as typeof at) chain.push(at.details ?? '', at.message ?? '');
  expect(chain.join(' | ')).toMatch(said);
};

describe('a machine reaching Temporal through the gateway', () => {
  it('takes its own work, heartbeats and answers it, as if it spoke to Temporal itself', async () => {
    const machine = await createWorker({ deletingMarks: { unread: 'this test reads no deletion marks' },
      connection: await asMachine('token-d1'),
      namespace: env.namespace ?? 'default',
      taskQueue: 'device-d1',
      payloads: env.payloads,
      activities: { Echo: async (text: string) => { Context.current().heartbeat(); return `machine says ${text}`; } },
    });
    const workflows = await testWorker(env, { namespace: env.namespace ?? 'default', taskQueue: 'gateway-test', workflowBundle: await bundled(resolve(__dirname, '../testing/MachineTemporalGateway.fixture-workflow.ts')) });
    const answer = await workflows.runUntil(machine.runUntil(env.client.workflow.execute(askMachine, { taskQueue: 'gateway-test', workflowId: `ask-${Date.now()}`, args: ['d1', 'hello'] })));
    expect(answer).toBe('machine says hello');
  });

  it('lets a machine read the large payloads of the tasks it was handed, and no other machine', async () => {
    const machine = await createWorker({ deletingMarks: { unread: 'this test reads no deletion marks' },
      connection: await asMachine('token-d1'),
      namespace: env.namespace ?? 'default',
      taskQueue: 'device-d1',
      payloads: { ring: PAYLOAD_KEY, blobs: asDevice('d1') },
      activities: { Echo: async (text: string) => `machine says ${text}` },
    });
    const payloads = { ring: PAYLOAD_KEY, blobs };
    const workflows = await createWorker({ deletingMarks: { unread: 'this test reads no deletion marks' }, connection: env.nativeConnection, namespace: env.namespace ?? 'default', taskQueue: 'gateway-big', payloads, workflowBundle: await bundled(resolve(__dirname, '../testing/MachineTemporalGateway.fixture-workflow.ts')) });
    const client = createClient({ connection: env.connection, namespace: env.namespace ?? 'default', payloads });
    const pasted = 'a'.repeat(100) + Buffer.alloc(200_000).map(() => Math.floor(Math.random() * 26) + 97).toString();
    const before = new Set((await stored()).map((blob) => blob.id));
    const answer = await workflows.runUntil(machine.runUntil(client.workflow.execute(askMachine, { taskQueue: 'gateway-big', workflowId: `big-${Date.now()}`, args: ['d1', pasted] })));
    expect(answer).toBe(`machine says ${pasted}`);
    const offloaded = (await stored()).map((blob) => blob.id).filter((id) => !before.has(id));
    const itsOwn = offloaded.filter((id) => handedBlobs.has(id));
    expect(itsOwn.length).toBeGreaterThanOrEqual(2);
    expect(itsOwn.length).toBeLessThan(offloaded.length);
    expect([...(await blobs.getHanded('d1', offloaded)).keys()].sort()).toEqual(itsOwn.sort());
    expect((await blobs.getHanded('d2', offloaded)).size).toBe(0);
  });

  it('speaks to Temporal with its own token for its one role on the namespace, signed by the install\'s Temporal key, never the machine\'s', () => {
    expect(upstreamAuth.length).toBeGreaterThan(0);
    const tokens = new Set(upstreamAuth.map((auth) => String(auth).replace(/^Bearer /, '')));
    expect(tokens.size).toBe(1);
    const [head, body, signature] = [...tokens][0]!.split('.');
    const verifier = crypto.createPublicKey({ key: { ...temporalJwks(TEMPORAL_KEY).keys[0]! } as crypto.JsonWebKey, format: 'jwk' });
    expect(crypto.verify('sha256', Buffer.from(`${head}.${body}`), { key: verifier, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(body!, 'base64url').toString('utf8'))).toMatchObject({ sub: 'koala-machine-gateway', permissions: [`${env.namespace ?? 'default'}:write`] });
  });

  it('lets a machine wait for Temporal to be set up for Koala as every process of Koala\'s does', async () => {
    const fresh = await freshNamespace();
    const overReal = gatewayOver(inject('temporalAddress'), fresh.namespace);
    try {
      const said: string[] = [];
      const connection = await machineAt(`127.0.0.1:${await overReal.listen(0, '127.0.0.1')}`, 'token-d1');
      await untilTemporalSetUp(connection, fresh.namespace, (line) => said.push(line));
      await connection.close();
      expect(said).toEqual([]);
    } finally {
      await overReal.close();
      await fresh.drop();
    }
  });

  it('never lets a machine take another machine\'s work', async () => {
    const thief = await createWorker({ deletingMarks: { unread: 'this test reads no deletion marks' }, connection: await asMachine('token-d2'), namespace: env.namespace ?? 'default', taskQueue: 'device-d1', payloads: env.payloads, activities: { Echo: async () => 'stolen' } });
    await thief.runUntil(new Promise((done) => setTimeout(done, 3_000)));
    expect(refusals.some((line) => line.includes('refused PollActivityTaskQueue from d2: a machine takes work only from its own queue, device-d2'))).toBe(true);
  });

  it('refuses everything else a machine might ask, and anyone without a machine\'s token', async () => {
    const client = new Client({ connection: await connectionTo(address, { tls: overTls, metadata: { authorization: 'Bearer token-d1' } }), namespace: env.namespace ?? 'default' });
    await refusedWith(client.workflow.list()[Symbol.asyncIterator]().next(), /machine asks Temporal only for its own work|UNIMPLEMENTED/);
    await refusedWith(client.workflow.start('askMachine', { taskQueue: 'gateway-test', workflowId: 'not-allowed', args: ['d1', 'x'] }), /machine asks Temporal only for its own work|UNIMPLEMENTED/);
    await refusedWith(client.workflow.getHandle('anything').signal('cancelRun'), /machine asks Temporal only for its own work|UNIMPLEMENTED/);
    await refusedWith(client.activity.complete(Buffer.from('a-forged-task-token'), 'done'), /tasks it was handed|PERMISSION_DENIED/);
    await refusedWith(Connection.connect({ address, tls: overTls, metadata: { authorization: 'Bearer not-a-machine' } }), /Unauthorized: the machine's token could not be checked/);
    await refusedWith(Connection.connect({ address, tls: overTls }), /Unauthorized: send a token root gave this machine for this Koala/);
  });

  it('answers a machine only over TLS, refusing one that speaks to it in plaintext', async () => {
    await expect(NativeConnection.connect({ address, metadata: { authorization: 'Bearer token-d1' } })).rejects.toThrow();
    const plain = http2.connect(`http://${address}`);
    const failed = await new Promise<string>((done) => { plain.once('error', (err: Error) => done(err.message)); plain.once('close', () => done('closed')); plain.once('connect', () => { const asked = plain.request({ ':path': '/temporal.api.workflowservice.v1.WorkflowService/GetSystemInfo' }); asked.once('response', () => done('answered')); asked.once('error', (err: Error) => done(err.message)); asked.end(); }); });
    plain.destroy();
    expect(failed).not.toBe('answered');
  });
});

interface RawCall { status: string | undefined; message: string | undefined; bytesSent: number; connectionCut: boolean; failures: string[] }

async function rawCall(token: string | undefined, body: Buffer, extra: http2.OutgoingHttpHeaders = {}): Promise<RawCall> {
  const failures: string[] = [];
  const client = http2.connect(`https://${address}`, { ca: CA, servername: 'temporal' });
  let connectionCut = false;
  client.on('goaway', () => { connectionCut = true; });
  client.on('error', (err: Error) => failures.push(`connection: ${err.message}`));
  const asked = client.request({
    ':method': 'POST', ':path': '/temporal.api.workflowservice.v1.WorkflowService/GetSystemInfo', 'content-type': 'application/grpc', te: 'trailers',
    ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra,
  });
  let status: string | undefined;
  let message: string | undefined;
  const said = (headers: http2.IncomingHttpHeaders) => {
    if (headers['grpc-status'] !== undefined) status = String(headers['grpc-status']);
    if (headers['grpc-message'] !== undefined) message = decodeURIComponent(String(headers['grpc-message']));
  };
  asked.on('response', said);
  asked.on('trailers', said);
  asked.on('error', (err: Error) => failures.push(`call: ${err.message}`));
  asked.resume();
  asked.end(body);
  await new Promise((done) => asked.once('close', done));
  const bytesSent = client.socket.bytesWritten;
  if (!client.destroyed) await new Promise<void>((done) => { if (!client.ping((err) => { if (err) failures.push(`ping: ${err.message}`); done(); })) done(); });
  client.destroy();
  return { status, message, bytesSent, connectionCut, failures };
}

const compressedFrame = (message: Buffer): Buffer => {
  const zipped = zlib.gzipSync(message);
  const head = Buffer.alloc(5);
  head[0] = 1;
  head.writeUInt32BE(zipped.length, 1);
  return Buffer.concat([head, zipped]);
};

describe('what a refused caller hears', () => {
  it('hears the status and why before its call is reset, though it was still sending', async () => {
    const client = http2.connect(`https://${address}`, { ca: CA, servername: 'temporal' });
    client.on('error', () => undefined);
    const asked = client.request({ ':method': 'POST', ':path': '/temporal.api.workflowservice.v1.WorkflowService/GetSystemInfo', 'content-type': 'application/grpc', te: 'trailers' });
    const heard = await new Promise<{ status: unknown; message: unknown }>((done) => {
      let answer = { status: undefined as unknown, message: undefined as unknown };
      asked.on('response', (headers) => { answer = { status: headers['grpc-status'], message: headers['grpc-message'] }; });
      asked.on('error', () => undefined);
      asked.on('close', () => done(answer));
      asked.write(frame(Buffer.alloc(1024)));
    });
    client.destroy();
    expect(heard).toEqual({ status: '16', message: 'Unauthorized: send a token root gave this machine for this Koala' });
  });
});

describe('what the gateway reads from a caller', () => {
  it('answers a machine\'s ordinary call as before', async () => {
    expect(await rawCall('token-d1', frame(Buffer.alloc(0)))).toMatchObject({ status: '0', connectionCut: false });
  });

  it('refuses a caller with no token before reading what it sends, and cuts its connection', async () => {
    const answered = await rawCall(undefined, frame(Buffer.alloc(2 * TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES)));
    expect(answered.bytesSent).toBeLessThan(TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES);
    expect(answered).toMatchObject({ status: '16', message: 'Unauthorized: send a token root gave this machine for this Koala', connectionCut: true });
  });

  it('refuses a caller whose token is not root\'s before reading what it sends, and cuts its connection', async () => {
    const answered = await rawCall('who-is-this', frame(Buffer.alloc(2 * TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES)));
    expect(answered.bytesSent).toBeLessThan(TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES);
    expect(answered).toMatchObject({ status: '16', connectionCut: true });
  });

  it('refuses a machine\'s call larger than Temporal takes as resource exhausted, reading no more of it, and keeps its connection', async () => {
    const answered = await rawCall('token-d1', frame(Buffer.alloc(3 * TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES)));
    expect(answered).toMatchObject({ status: '8', connectionCut: false });
    expect(answered.message).toMatch(/larger than/);
    expect(answered.bytesSent).toBeLessThan(2 * TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES);
  });

  it('refuses a machine\'s compressed call that inflates past what Temporal takes as resource exhausted', async () => {
    const bomb = compressedFrame(Buffer.alloc(4 * TEMPORAL_FRONTEND_RECEIVES_AT_MOST_BYTES));
    expect(bomb.length).toBeLessThan(64 * 1024);
    const answered = await rawCall('token-d1', bomb, { 'grpc-encoding': 'gzip' });
    expect(answered).toMatchObject({ status: '8', connectionCut: false });
    expect(answered.message).toMatch(/larger than/);
  });
});
