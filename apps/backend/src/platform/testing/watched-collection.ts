import { EventEmitter } from 'node:events';
import type { Collection, Db } from 'mongodb';
import { keepWrittenDocuments } from '../lib/change-streams.js';

export interface FakeStream extends EventEmitter { closed: number; close(): Promise<void> }

export function watchedCollection<T extends { id?: string }>(collectionName: string) {
  const streams: FakeStream[] = [];
  const opened: unknown[] = [];
  const collection = {
    collectionName,
    dbName: 'fake',
    watch: (pipeline: unknown, options: unknown) => {
      opened.push({ pipeline, options });
      const stream = Object.assign(new EventEmitter(), { closed: 0, async close() { stream.closed += 1; } }) as FakeStream;
      streams.push(stream);
      return stream;
    },
  } as unknown as Collection<T>;
  return { collection, streams, opened };
}

export const keptInTheFake = (collectionName: string): Promise<void> => keepWrittenDocuments({
  databaseName: 'fake',
  listCollections: () => ({ toArray: async () => [{ name: collectionName }] }),
  command: async () => ({ ok: 1 }),
} as unknown as Db, [collectionName]);
