import { EventEmitter } from 'node:events';
import { MongoServerError, type Document } from 'mongodb';
import type { ReplicaSetClient, ServerBecame } from '../src/mongo/replica-set.js';

type Phase = 'standalone' | 'unmade' | 'electing' | 'primary';

const TYPE_OF: Readonly<Record<Phase, string>> = { standalone: 'Standalone', unmade: 'RSGhost', electing: 'RSSecondary', primary: 'RSPrimary' };

export interface ScriptedMongoClient extends ReplicaSetClient {
  close(): Promise<void>;
}

export interface ScriptedMongod {
  clientFor: (uri: string) => ScriptedMongoClient;
  uris: string[];
  asked: string[];
  initiated: Document[];
  refusedInitiating: number[];
  clients(): { opened: number; closed: number };
}

const refused = (code: number, codeName: string, errmsg: string): MongoServerError => new MongoServerError({ ok: 0, code, codeName, errmsg, message: errmsg });

export function scriptedMongod(options: { port: number; replSet?: string }): ScriptedMongod {
  const host = `127.0.0.1:${options.port}`;
  let phase: Phase = options.replSet === undefined ? 'standalone' : 'unmade';
  const listening = new Set<EventEmitter>();
  const uris: string[] = [];
  const asked: string[] = [];
  const initiated: Document[] = [];
  const refusedInitiating: number[] = [];
  const counts = { opened: 0, closed: 0 };

  const becomes = (next: Phase): void => {
    phase = next;
    const event: ServerBecame = { newDescription: { type: TYPE_OF[next] } };
    for (const client of listening) client.emit('serverDescriptionChanged', event);
  };

  const hello = (): Document => {
    if (phase === 'standalone') return { isWritablePrimary: true, ok: 1 };
    if (phase === 'unmade') return { isWritablePrimary: false, secondary: false, isreplicaset: true, info: 'Does not have a valid replica set config', ok: 1 };
    return { setName: options.replSet, isWritablePrimary: phase === 'primary', secondary: phase === 'electing', hosts: [host], me: host, ...(phase === 'primary' ? { primary: host } : {}), ok: 1 };
  };

  const commandLine = (): Document => ({
    argv: ['mongod', '--port', String(options.port), ...(options.replSet === undefined ? [] : ['--replSet', options.replSet])],
    parsed: { net: { port: options.port, bindIp: '127.0.0.1' }, ...(options.replSet === undefined ? {} : { replication: { replSet: options.replSet } }) },
    ok: 1,
  });

  const initiate = (config: Document): Document => {
    if (phase === 'standalone') throw refused(76, 'NoReplicationEnabled', 'This node was not started with replication enabled.');
    if (phase !== 'unmade') {
      refusedInitiating.push(23);
      throw refused(23, 'AlreadyInitialized', 'already initialized');
    }
    initiated.push(config);
    becomes('electing');
    setImmediate(() => becomes('primary'));
    return { ok: 1 };
  };

  const databases = new Set<string>(['admin', 'config', 'local']);

  const answer = (database: string, command: Document): Document => {
    const name = Object.keys(command)[0] ?? '';
    asked.push(name);
    if (name === 'hello') return hello();
    if (name === 'getCmdLineOpts') return commandLine();
    if (name === 'replSetInitiate') return initiate(command.replSetInitiate as Document);
    if (name === 'create') {
      databases.add(database);
      return { ok: 1 };
    }
    if (name === 'listDatabases') return { databases: [...databases].map((one) => ({ name: one })), ok: 1 };
    if (name === 'dropDatabase') {
      databases.delete(database);
      return { dropped: database, ok: 1 };
    }
    throw refused(59, 'CommandNotFound', `no such command: '${name}'`);
  };

  return {
    clientFor(uri) {
      uris.push(uri);
      counts.opened += 1;
      const events = new EventEmitter();
      let connected = false;
      return {
        db: (database: string) => ({
          command: async (command: Document) => {
            if (!connected) {
              connected = true;
              listening.add(events);
              events.emit('serverDescriptionChanged', { newDescription: { type: TYPE_OF[phase] } } satisfies ServerBecame);
            }
            return answer(database, command);
          },
        }),
        on(event, listener) { events.on(event, listener); },
        off(event, listener) { events.off(event, listener); },
        async close() {
          listening.delete(events);
          counts.closed += 1;
        },
      };
    },
    uris,
    asked,
    initiated,
    refusedInitiating,
    clients: () => ({ ...counts }),
  };
}
