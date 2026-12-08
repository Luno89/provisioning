import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { answeringIn, answersThrough, connectCommand, probeCommand } from './node-ports.js';
import { onLoopback } from './loopback.js';

describe('what a probe of node ports printed', () => {
  it('reads which ports said something back', () => {
    expect(answeringIn('30080 64\n31443 0\n32001 12\nnoise\n')).toEqual([30080, 32001]);
    expect(probeCommand('100.64.0.1', [30080, 31443])).toMatch(/python3 \/tmp\/node-port-probe\.py 100\.64\.0\.1 30080 31443$/);
    expect(connectCommand('127.0.0.1', [30080, 31443])).toMatch(/python3 \/tmp\/node-port-connect\.py 127\.0\.0\.1 30080 31443$/);
  });
});

describe('answersThrough', () => {
  let servers: Server[] = [];
  let sockets: Socket[] = [];
  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
    servers = [];
    sockets = [];
  });
  const listen = async (handler: (socket: Socket) => void) => {
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => undefined);
      handler(socket);
    });
    servers.push(server);
    return onLoopback(server);
  };

  it('counts a port as answering only when something comes back, as a forward that accepts and then drops says nothing', async () => {
    expect(await answersThrough(await listen((socket) => socket.end('HTTP/1.0 404 Not Found\r\n\r\n')))).toBe(true);
    expect(await answersThrough(await listen((socket) => socket.end()))).toBe(false);
  });
});
