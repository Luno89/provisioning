import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { afterAll, beforeAll } from 'vitest';
import { temporalAt, type TestTemporal } from '@koala/engine-core/testing/temporal';
import { ownTemporal, testTemporalPlace, type OwnTemporal, type TemporalSettings, type TemporalTrust } from '@koala/environments/testing';

export interface TemporalWorld {
  env: TestTemporal;
  rootDir: string;
  certificates: TemporalTrust;
  front: { address: string };
  plain: { address: string };
}

interface MachinePayloadsAnswer {
  ring: { current: string };
  temporal: { address: string; namespace: string; ca: string; serverName: string };
}

export const IDLE_POLLS_END_SOON: TemporalSettings = { 'matching.longPollExpirationInterval': '5s' };

export function temporalBehindTls(prefix: string, settings: TemporalSettings = {}): TemporalWorld {
  const world = {} as TemporalWorld;
  let server: OwnTemporal | undefined;
  beforeAll(async () => {
    world.rootDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    server = await ownTemporal(await testTemporalPlace(path.join(world.rootDir, 'temporal')), settings);
    world.certificates = server.trust;
    world.env = await temporalAt(server.temporal.address());
    world.front = { address: server.temporal.tlsAddress() };
    world.plain = { address: server.temporal.address() };
  });
  afterAll(async () => {
    await world.env?.teardown();
    await server?.remove();
    await fs.rm(world.rootDir, { recursive: true, force: true });
  });
  return world;
}

const machinePayloadsAnswer = (world: TemporalWorld, key: string, address: string): MachinePayloadsAnswer => ({
  ring: { current: key },
  temporal: { address, namespace: 'default', ca: world.certificates.ca, serverName: world.certificates.serverName },
});

export interface KoalaAnswering {
  at: string;
  key: string;
  temporalAt?: string;
  connected?: (socket: Socket) => void;
  asked?: () => void;
}

export async function koalaAnsweringPayloads(world: TemporalWorld, answering: KoalaAnswering): Promise<{ koala: Server; port: number }> {
  const http = createServer();
  const koala = new Server(http);
  koala.of(answering.at).on('connection', (socket) => {
    answering.connected?.(socket);
    socket.on('machine:payloads', (_payload: unknown, ack: (answer: unknown) => void) => {
      answering.asked?.();
      ack(machinePayloadsAnswer(world, answering.key, answering.temporalAt ?? world.front.address));
    });
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  const { port } = http.address() as { port: number };
  return { koala, port };
}
