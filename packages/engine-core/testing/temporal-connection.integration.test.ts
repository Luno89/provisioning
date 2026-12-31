import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { Connection } from '@temporalio/client';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { portToHandOn } from './ports.js';
import { temporalAt } from './temporal.js';
import { connectionTo } from './temporal-connection.js';

const LATER_THAN_THE_SDK_WAITS = 11_000;
const slow: { server: Server; sockets: Set<Socket> }[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { server, sockets } of slow.splice(0)) {
    for (const socket of sockets) socket.destroy();
    await new Promise((closed) => server.close(closed));
  }
});

async function aTemporalTooBusyToAnswerYet({ answersAtOnce = 0 } = {}): Promise<string> {
  const [host, port] = inject('temporalAddress').split(':');
  const answersFrom = Date.now() + LATER_THAN_THE_SDK_WAITS;
  let taken = 0;
  const sockets = new Set<Socket>();
  const held = (socket: Socket): Socket => {
    sockets.add(socket);
    return socket.on('error', () => socket.destroy()).on('close', () => sockets.delete(socket));
  };
  const server = createServer((asked) => {
    held(asked);
    taken += 1;
    setTimeout(() => {
      if (asked.destroyed) return;
      const real = held(connect(Number(port), host));
      asked.on('close', () => real.destroy());
      real.on('close', () => asked.destroy());
      asked.pipe(real).pipe(asked);
    }, taken <= answersAtOnce ? 0 : Math.max(0, answersFrom - Date.now()));
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  slow.push({ server, sockets });
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('a test\'s connection to a Temporal that is up', () => {
  it('is waited for while Temporal takes the connection and is slow to answer on it', async () => {
    const connection = await connectionTo(await aTemporalTooBusyToAnswerYet());
    expect((await connection.workflowService.getSystemInfo({})).serverVersion).toBeTruthy();
    await connection.close();
  });

  it('is waited for the same way by the environment test files share, whose worker connected before its client', async () => {
    const env = await temporalAt(await aTemporalTooBusyToAnswerYet({ answersAtOnce: 1 }));
    expect((await env.connection.workflowService.getSystemInfo({})).serverVersion).toBeTruthy();
    await env.teardown();
  });

  it('is given up on where nothing listens, naming the address, before the SDK is left to try it', async () => {
    const address = `127.0.0.1:${await portToHandOn()}`;
    const tried = vi.spyOn(Connection, 'connect');
    await expect(temporalAt(address)).rejects.toThrow(`nothing listens on ${address}, so this Temporal is gone`);
    await expect(connectionTo(address)).rejects.toThrow(`nothing listens on ${address}, so this Temporal is gone`);
    expect(tried).not.toHaveBeenCalled();
  });
});
