import { connect, createServer, type Socket } from 'node:net';

export interface Outage {
  address: string;
  readonly refused: number;
  down(): void;
  drop(): void;
  up(): void;
  opened(): Promise<void>;
  activity(): Promise<void>;
  close(): Promise<void>;
}

export async function outageInFrontOf(target: string): Promise<Outage> {
  const [host, port] = [target.slice(0, target.lastIndexOf(':')), Number(target.slice(target.lastIndexOf(':') + 1))];
  const open = new Set<Socket>();
  const onOpen = new Set<() => void>();
  const onActivity = new Set<() => void>();
  let away = false;
  let refused = 0;
  const wake = (waiters: Set<() => void>): void => { for (const done of waiters) done(); waiters.clear(); };
  const cut = (): void => { for (const socket of open) socket.destroy(); open.clear(); };
  const server = createServer((client) => {
    client.on('error', () => undefined);
    if (away) { refused += 1; client.destroy(); return; }
    const upstream = connect(port, host);
    upstream.on('error', () => client.destroy());
    client.on('data', () => wake(onActivity));
    client.on('close', () => { upstream.destroy(); open.delete(client); open.delete(upstream); });
    upstream.on('close', () => { client.destroy(); open.delete(client); open.delete(upstream); });
    open.add(client);
    open.add(upstream);
    client.pipe(upstream);
    upstream.pipe(client);
    wake(onOpen);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  if (!at || typeof at === 'string') throw new Error('the relay in front of Temporal has no port');
  return {
    address: `127.0.0.1:${at.port}`,
    get refused() { return refused; },
    down: () => { away = true; cut(); },
    drop: () => { cut(); },
    up: () => { away = false; },
    opened: () => new Promise<void>((done) => { onOpen.add(done); }),
    activity: () => new Promise<void>((done) => { onActivity.add(done); }),
    close: () => new Promise<void>((done) => { cut(); server.close(() => done()); }),
  };
}
