import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { processScratch, writePrivate } from './files.js';

interface Holder {
  pid: number;
  id: string;
  at: string;
}

async function presence(): Promise<{ holder: Holder; end(): Promise<void> }> {
  const id = randomUUID();
  const at = process.platform === 'win32' ? `\\\\.\\pipe\\koala-${id}` : join(processScratch('koala-lock'), id);
  const waiting = new Set<Socket>();
  const server = createServer((socket) => {
    waiting.add(socket);
    socket.once('close', () => waiting.delete(socket));
  });
  await new Promise<void>((listening, refused) => {
    server.once('error', refused);
    server.listen(at, listening);
  });
  return {
    holder: { pid: process.pid, id, at },
    end: () => new Promise((closed) => {
      server.close(() => closed());
      for (const socket of waiting) socket.destroy();
    }),
  };
}

const GONE_ALREADY = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET']);

const ended = (holder: Holder, waiting: () => void): Promise<void> => new Promise((resolve, reject) => {
  let connected = false;
  const socket = connect(holder.at, () => { connected = true; waiting(); });
  socket.resume();
  socket.once('error', (err: NodeJS.ErrnoException) => {
    if (connected || GONE_ALREADY.has(err.code ?? '')) resolve();
    else reject(err);
  });
  socket.once('close', () => resolve());
});

const absent = (err: NodeJS.ErrnoException): undefined => {
  if (err.code === 'ENOENT') return undefined;
  throw err;
};

const holderOf = async (lock: string): Promise<Holder | undefined> => {
  const said = await readFile(lock, 'utf8').catch(absent);
  return said === undefined ? undefined : JSON.parse(said) as Holder;
};

async function takes(lock: string, holder: Holder): Promise<boolean> {
  try {
    await writePrivate(lock, JSON.stringify(holder), { replace: false });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

const clearLeftBy = (lock: string, gone: Holder): Promise<void> => oneAtATime(`${lock}.clearing`, async () => {
  if ((await holderOf(lock))?.id === gone.id) await rm(lock, { force: true });
});

export async function oneAtATime<T>(lock: string, work: () => Promise<T>, waitingFor: (pid: number) => void = () => undefined): Promise<T> {
  const here = await presence();
  try {
    while (!(await takes(lock, here.holder))) {
      const holder = await holderOf(lock);
      if (!holder) continue;
      await ended(holder, () => waitingFor(holder.pid));
      await clearLeftBy(lock, holder);
    }
    try {
      return await work();
    } finally {
      await rm(lock, { force: true });
    }
  } finally {
    await here.end();
  }
}
