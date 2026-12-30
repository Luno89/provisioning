import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BlobReach } from '@koala/engine-core/payloads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deviceQueue, startDeviceWorker, type DeviceWorkerOptions } from './engine-worker.js';
import { IdleGate } from './idle-gate.js';
import { temporalAt, untilPolling, watchedRun, type TestTemporal } from '@koala/engine-core/testing/temporal';
import { makeCertificates } from '@koala/engine-core/testing/temporal-tls';
import { runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { runStamp } from '@koala/environments';
import { temporalSetUpStep, temporalWipe } from '@koala/environments/temporal';
import { ownTemporal, testTemporalPlace, type OwnTemporal, type TemporalTrust } from '@koala/environments/testing';

let server: OwnTemporal | undefined;
let env: TestTemporal;
let rootDir: string;
let own: TemporalTrust;
let other: TemporalTrust;
let front: { address: string };

const blobs: BlobReach = { async put() { return undefined; }, async get() { return new Map(); } };

beforeAll(async () => {
  other = makeCertificates();
  rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'koala-device-tls-'));
  server = await ownTemporal(await testTemporalPlace(path.join(rootDir, 'temporal')));
  own = server.trust;
  env = await temporalAt(server.temporal.address());
  front = { address: server.temporal.tlsAddress() };
});

afterAll(async () => {
  if (env) await env.teardown();
  await server?.remove();
  await fs.rm(rootDir, { recursive: true, force: true });
});

const options = (deviceId: string, address: string, certificates: TemporalTrust): DeviceWorkerOptions => ({
  rootDir,
  deviceId,
  hides: async () => [],
  address,
  tls: { ca: certificates.ca, serverName: own.serverName },
  token: 'device-token',
  payloads: { ring: { current: 'device-tls-payload-key-0123456789abcdef' }, blobs },
  gate: new IdleGate(),
  say: () => undefined,
});

describe('how the machine reaches Temporal', () => {
  it('refuses a Temporal that answers in plaintext', async () => {
    await expect(startDeviceWorker(options('plain-desk', env.address, own))).rejects.toThrow(/tls|handshake|certificate|transport/i);
  });

  it('refuses a Temporal whose certificate is not signed by the install\'s own certificate authority', async () => {
    await expect(startDeviceWorker(options('stranger-desk', front.address, other))).rejects.toThrow(/certificate|unknown ?issuer|invalid peer|tls|handshake/i);
  });

  it('waits, saying so, until its namespace is there with the search attributes Koala uses, and then takes work', async () => {
    const namespace = `${runStamp(process.env)}-device-wait-${randomUUID().slice(0, 8)}`;
    const said: string[] = [];
    let heard: () => void = () => undefined;
    const waiting = new Promise<string>((resolve) => { heard = () => resolve('waited'); });
    const starting = startDeviceWorker({ ...options('wait-desk', front.address, own), namespace, say: (line) => { said.push(line); heard(); } });
    const first = await Promise.race([waiting, starting.then(() => 'started before its namespace was there', (err: Error) => `failed: ${err.message}`)]);
    expect(first).toBe('waited');
    expect(said[0]).toBe(`waiting for Temporal's namespace ${namespace} to be set up: the namespace is not there yet`);
    await runSteps([temporalSetUpStep({ ...server!.temporal.at, namespace })], {}, memoryReporter());
    const worker = await starting;
    const { running, ended } = watchedRun(worker);
    await untilPolling(env.client, { namespace, queue: deviceQueue('wait-desk'), ended });
    worker.shutdown();
    await running;
    await temporalWipe(server!.temporal.at)({}, { line: () => undefined }, { mark: namespace });
    expect(worker.getState()).toBe('STOPPED');
  });

  it('takes work over TLS from a Temporal its install\'s certificate authority signed', async () => {
    const worker = await startDeviceWorker(options('tls-desk', front.address, own));
    const { running, ended } = watchedRun(worker);
    await untilPolling(env.client, { queue: deviceQueue('tls-desk'), ended });
    worker.shutdown();
    await running;
    expect(worker.getState()).toBe('STOPPED');
  });
});
