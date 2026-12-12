import { execFileSync } from 'node:child_process';
import { connect, createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { CONTAINER_ENDPOINTS, noteContainerEndpoint } from '@koala/provision/testing';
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

    expect(watch.taken()).toEqual({ programs: ['true'], connected: true, listened: true, container: false });
    expect(watch.taken()).toEqual({ programs: [], connected: false, listened: false, container: false });
  });

  it('says a connection reached a container when a setup named the address it went to as a container\'s', async () => {
    const watch = watchReach();
    watch.taken();
    const server = createServer((socket) => socket.end());
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const { port } = server.address() as AddressInfo;
    const reach = async (): Promise<boolean> => {
      await new Promise<void>((closed) => connect(port, '127.0.0.1').on('close', () => closed()).resume());
      return watch.taken().container;
    };
    const before = process.env[CONTAINER_ENDPOINTS];
    try {
      expect(await reach()).toBe(false);
      noteContainerEndpoint(process.env, { host: '127.0.0.1', port });
      expect(await reach()).toBe(true);
    } finally {
      if (before === undefined) delete process.env[CONTAINER_ENDPOINTS]; else process.env[CONTAINER_ENDPOINTS] = before;
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it('is one watch however many times a process asks for it', () => {
    expect(watchReach()).toBe(watchReach());
  });
});
