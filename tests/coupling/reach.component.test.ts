import { execFileSync } from 'node:child_process';
import { connect, createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { watchReach } from './reach.js';

describe('what a test file reached outside its own process', () => {
  it('names the programs it started and whether it opened a connection or listened, each file afresh', async () => {
    const watch = watchReach();
    watch.taken();

    execFileSync('true');
    const server = createServer((socket) => socket.end());
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((closed) => connect(port, '127.0.0.1').on('close', () => closed()).resume());
    await new Promise<void>((done) => server.close(() => done()));

    expect(watch.taken()).toEqual({ programs: ['true'], connected: true, listened: true });
    expect(watch.taken()).toEqual({ programs: [], connected: false, listened: false });
  });

  it('is one watch however many times a process asks for it', () => {
    expect(watchReach()).toBe(watchReach());
  });
});
