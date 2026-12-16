import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { outageInFrontOf, type Outage } from './outage.js';

const servers: Server[] = [];
const relays: Outage[] = [];
afterEach(async () => {
  for (const relay of relays.splice(0)) await relay.close();
  for (const server of servers.splice(0)) await new Promise<void>((done) => { server.close(() => done()); });
});

async function echo(): Promise<string> {
  const server = createServer((socket) => { socket.on('error', () => undefined); socket.pipe(socket); });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  if (!at || typeof at === 'string') throw new Error('the echo server has no port');
  return `127.0.0.1:${at.port}`;
}

const opened = (address: string): Promise<Socket> => new Promise((done, failed) => {
  const [host, port] = address.split(':');
  const socket = connect(Number(port), host!, () => done(socket));
  socket.once('error', failed);
});

const said = (socket: Socket, text: string): Promise<string> => new Promise((done) => {
  socket.once('data', (data) => done(data.toString()));
  socket.write(text);
});

const ended = (socket: Socket): Promise<void> => new Promise((done) => {
  if (socket.destroyed) { done(); return; }
  socket.once('close', () => done());
});

describe('a server that goes away and comes back, as Temporal does while an upgrade restarts it', () => {
  it('passes everything through while up, cuts every open connection and refuses new ones while down, and passes again once up', async () => {
    const relay = await outageInFrontOf(await echo());
    relays.push(relay);
    const before = await opened(relay.address);
    expect(await said(before, 'hello')).toBe('hello');
    relay.down();
    await ended(before);
    const refused = await opened(relay.address).then(async (socket) => { await ended(socket); return 'cut'; }, () => 'refused');
    expect(['cut', 'refused']).toContain(refused);
    expect(relay.refused).toBe(1);
    relay.up();
    const after = await opened(relay.address);
    expect(await said(after, 'again')).toBe('again');
    after.destroy();
  });

  it('drops open connections while staying up, letting fresh connections open at once', async () => {
    const relay = await outageInFrontOf(await echo());
    relays.push(relay);
    const first = await opened(relay.address);
    const sawTraffic = relay.activity();
    expect(await said(first, 'ping')).toBe('ping');
    await sawTraffic;
    const reopened = relay.opened();
    relay.drop();
    await ended(first);
    const second = await opened(relay.address);
    await reopened;
    expect(await said(second, 'pong')).toBe('pong');
    expect(relay.refused).toBe(0);
    second.destroy();
  });
});
