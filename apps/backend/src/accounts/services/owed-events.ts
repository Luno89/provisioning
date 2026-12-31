import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SecurityEvent } from '../lib/security-events.js';

export interface OwedEvent {
  event: SecurityEvent;
  alreadyMailed: boolean;
  attempts: number;
  lastTriedAt: string;
  why: string;
}

export interface OwedEvents {
  all(): Promise<OwedEvent[]>;
  keep(owed: OwedEvent): Promise<void>;
  drop(id: string): Promise<void>;
}

const WHOLE = '.json';

const noneWhenMissing = (err: NodeJS.ErrnoException): string[] => {
  if (err.code === 'ENOENT') return [];
  throw err;
};

async function onDisk(file: string, flags: string, work: (handle: fs.FileHandle) => Promise<void> = async () => undefined): Promise<void> {
  const handle = await fs.open(file, flags, 0o600);
  try {
    await work(handle);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function owedEventsIn(folder: string): OwedEvents {
  const fileOf = (id: string): string => path.join(folder, `${id}${WHOLE}`);
  return {
    all: async () => {
      const files = (await fs.readdir(folder).catch(noneWhenMissing)).filter((name) => name.endsWith(WHOLE));
      return Promise.all(files.map(async (name) => JSON.parse(await fs.readFile(path.join(folder, name), 'utf8')) as OwedEvent));
    },
    keep: async (owed) => {
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      const file = fileOf(owed.event.id);
      await onDisk(`${file}.part`, 'w', (handle) => handle.writeFile(JSON.stringify(owed)));
      await fs.rename(`${file}.part`, file);
      await onDisk(folder, 'r');
    },
    drop: (id) => fs.unlink(fileOf(id)),
  };
}
