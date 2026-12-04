import { EventEmitter } from 'node:events';
import type { Socket } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { refusedForNow } from '@koala/engine-core/socket-again';
import { linkToRoot } from './root-link.js';

function linked() {
  const socket = Object.assign(new EventEmitter(), { connected: true, io: { opts: { reconnection: true } }, connect: vi.fn(), close: vi.fn() });
  const said: string[] = [];
  let pauses = 0;
  const again: Reopening = { get seconds() { return 5; }, take: () => 5000, later: () => { throw new Error('asked again through after()'); }, after: async () => { pauses += 1; }, reset: () => undefined };
  const link = linkToRoot({
    rootUrl: 'https://root.test',
    client: { token: async () => 'token', freshToken: async () => 'token' },
    meshIp: async () => undefined,
    onKoala: () => undefined,
    onRemoved: () => undefined,
    say: (line) => said.push(line),
    connect: () => socket as unknown as Socket,
    again,
  });
  const settled = () => new Promise((done) => setImmediate(done));
  return { socket, said, link, pauses: () => pauses, settled };
}

describe('a machine\'s link to root after root ends it', () => {
  it('connects again by itself, after a pause, when root closed it, as when the token it held ran out', async () => {
    const machine = linked();
    machine.socket.emit('disconnect', 'io server disconnect');
    await machine.settled();
    expect(machine.socket.connect).toHaveBeenCalledTimes(1);
    expect(machine.pauses()).toBe(1);
  });

  it('connects again by itself when root refused it only for now', async () => {
    const machine = linked();
    machine.socket.emit('connect_error', refusedForNow('Koala could not look up this machine just now'));
    await machine.settled();
    expect(machine.socket.connect).toHaveBeenCalledTimes(1);
  });

  it('stays off, saying why, when root refused it for good', async () => {
    const machine = linked();
    machine.socket.emit('connect_error', new Error('Unauthorized'));
    await machine.settled();
    expect(machine.socket.connect).not.toHaveBeenCalled();
    expect(machine.said).toContain('root refused or could not be reached: Unauthorized');
  });

  it('closes its socket and never connects again once the machine closed its link', async () => {
    const machine = linked();
    machine.link.close();
    machine.socket.emit('disconnect', 'io server disconnect');
    await machine.settled();
    expect(machine.socket.close).toHaveBeenCalledTimes(1);
    expect(machine.socket.connect).not.toHaveBeenCalled();
    expect(machine.pauses()).toBe(0);
  });

  it('never connects again once root said the machine was removed', async () => {
    const machine = linked();
    machine.socket.emit('machine:removed');
    machine.socket.emit('disconnect', 'io server disconnect');
    await machine.settled();
    expect(machine.socket.connect).not.toHaveBeenCalled();
  });
});
