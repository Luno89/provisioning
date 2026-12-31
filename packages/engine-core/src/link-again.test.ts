import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { reopening, type Reopening } from './reopening.js';
import { SERVER_CLOSED } from './socket-again.js';
import { connectsAgainByItself, handedToken } from './link-again.js';

function link(active = false, who = 'this machine') {
  const pauses = reopening();
  const again: Reopening = { get seconds() { return pauses.seconds; }, take: () => pauses.take(), atLeast: (ms) => { pauses.atLeast(ms); }, later: () => { throw new Error('asked again through after()'); }, after: async () => { pauses.take(); }, reset: () => pauses.reset() };
  let connects = 0;
  const socket = Object.assign(new EventEmitter(), { active, connect: () => { connects += 1; return socket; } });
  const said: string[] = [];
  connectsAgainByItself(socket as never, { who, to: 'root', say: (line) => said.push(line), stopped: () => false, again });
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

  it('says which program connects again', async () => {
    const cli = link(false, 'koala');
    cli.socket.emit('disconnect', SERVER_CLOSED);
    await cli.settled();
    expect(cli.said).toEqual(['koala connects to root again in 5 s']);
  });

  it('leaves a connection that could not be opened to the socket, which opens it again by itself, so one wait runs, not two', async () => {
    const machine = link(true);
    machine.socket.emit('connect_error', Object.assign(new Error('websocket error'), { type: 'TransportError' }));
    await machine.settled();
    expect(machine.connects()).toBe(0);
    expect(machine.said).toEqual([]);
  });
});

describe('the token a machine\'s socket hands over each time it connects', () => {
  const answered = (auth: (answer: (data: Record<string, unknown>) => void) => void) => new Promise<Record<string, unknown>>((done) => { auth(done); });

  it('hands over a fresh token from root with what the socket always sends, and holds it', async () => {
    const said: string[] = [];
    const handed = handedToken(async () => 'token-1', { kind: 'agent' }, (reason) => said.push(reason));
    expect(await answered(handed.auth)).toEqual({ kind: 'agent', token: 'token-1' });
    expect(handed.held).toBe('token-1');
    expect(handed.refused).toBeUndefined();
    expect(said).toEqual([]);
  });

  it('says why root gave no token, connects without one so the refusal is heard, and forgets the refusal once root gives one', async () => {
    const said: string[] = [];
    const tokens = [Promise.reject(new Error('root refused this machine')), Promise.resolve('token-2')];
    const handed = handedToken(() => tokens.shift()!, { kind: 'agent' }, (reason) => said.push(reason));
    expect(await answered(handed.auth)).toEqual({ kind: 'agent' });
    expect(said).toEqual(['root refused this machine']);
    expect((handed.refused as Error).message).toBe('root refused this machine');
    expect(handed.held).toBeUndefined();
    expect(await answered(handed.auth)).toEqual({ kind: 'agent', token: 'token-2' });
    expect(handed.refused).toBeUndefined();
  });
});
