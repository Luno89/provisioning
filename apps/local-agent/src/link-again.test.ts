import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { SERVER_CLOSED } from '@koala/engine-core/socket-again';
import { connectsAgainByItself } from './link-again.js';

function link(active = false) {
  const pauses = reopening();
  const again: Reopening = { get seconds() { return pauses.seconds; }, take: () => pauses.take(), later: () => { throw new Error('asked again through after()'); }, after: async () => { pauses.take(); }, reset: () => pauses.reset() };
  let connects = 0;
  const socket = Object.assign(new EventEmitter(), { active, connect: () => { connects += 1; return socket; } });
  const said: string[] = [];
  connectsAgainByItself(socket as never, { to: 'root', say: (line) => said.push(line), stopped: () => false, again });
  const settled = () => new Promise((done) => { setImmediate(done); });
  return { socket, said, connects: () => connects, settled };
}

describe('a machine connecting again by itself', () => {
  it('waits longer each time it is closed again, and starts from the shortest wait once it connected', async () => {
    const machine = link();
    machine.socket.emit('disconnect', SERVER_CLOSED);
    await machine.settled();
    machine.socket.emit('disconnect', SERVER_CLOSED);
    await machine.settled();
    machine.socket.emit('connect');
    machine.socket.emit('disconnect', SERVER_CLOSED);
    await machine.settled();
    expect(machine.said).toEqual([
      'this machine connects to root again in 5 s',
      'this machine connects to root again in 10 s',
      'this machine connects to root again in 5 s',
    ]);
    expect(machine.connects()).toBe(3);
  });

  it('leaves a connection that could not be opened to the socket, which opens it again by itself, so one wait runs, not two', async () => {
    const machine = link(true);
    machine.socket.emit('connect_error', Object.assign(new Error('websocket error'), { type: 'TransportError' }));
    await machine.settled();
    expect(machine.connects()).toBe(0);
    expect(machine.said).toEqual([]);
  });
});
