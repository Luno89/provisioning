import { EventEmitter } from 'node:events';
import type { Socket } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { refusedForNow } from '@koala/engine-core/socket-again';
import { linkToRoot } from './root-link.js';
import { rootRemoval } from './machine-removal.js';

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

describe('a machine root removes, answering before it stops', () => {
  it('uninstalls, forgets its token, tells root it uninstalled, and stops its own service only after root has the answer and closed its link', async () => {
    const happened: string[] = [];
    const removal = rootRemoval({
      remove: async () => { happened.push('uninstalled'); happened.push('token and service files gone'); },
      stop: async () => { happened.push('its own service stopped'); },
      closing: async () => undefined,
      say: () => undefined,
    });
    const socket = Object.assign(new EventEmitter(), { connected: true, io: { opts: { reconnection: true } }, connect: vi.fn(), close: vi.fn() });
    linkToRoot({
      rootUrl: 'https://root.test',
      client: { token: async () => 'token', freshToken: async () => 'token' },
      meshIp: async () => undefined,
      onKoala: () => undefined,
      ...removal,
      say: () => undefined,
      connect: () => socket as unknown as Socket,
      again: { get seconds() { return 5; }, take: () => 5000, later: () => undefined, after: async () => undefined, reset: () => undefined } as unknown as Reopening,
    });
    let answered!: (answer: { uninstalled: boolean }) => void;
    const answer = new Promise<{ uninstalled: boolean }>((done) => { answered = done; });
    socket.emit('machine:removed', (given: { uninstalled: boolean }) => { happened.push('root told it uninstalled'); answered(given); });
    expect(await answer).toEqual({ uninstalled: true });
    expect(happened).toEqual(['uninstalled', 'token and service files gone', 'root told it uninstalled']);
    socket.emit('disconnect', 'io server disconnect');
    await removal.stopped;
    expect(happened).toEqual(['uninstalled', 'token and service files gone', 'root told it uninstalled', 'its own service stopped']);
  });
});
