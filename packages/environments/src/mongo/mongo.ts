import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bytes, composedEnvironment, freeAt, processProvider, serviceStep, type ComposeContext, type ComposeProject, type ProcessProvider, type Progress, type Provider, type ServiceContext, type Step, type StepState, type WipeScope } from '@koala/provision';
import { nodeStreams } from '@koala/engine-core/node-processes';
import type { Streams } from '@koala/engine-core/processes';
import { mongoClientFor } from './client.js';
import { ensureReplicaSet, replicaSetProblem, type ReplicaSetClient } from './replica-set.js';
import { argumentAfter, commandLineOf, processNaming, stopHeld, type CommandLine, type PlacedProcess } from '../held.js';
import { alive, gone, readOr, runOwnedEnv } from '../run.js';
import { defineDependency } from '../dependency.js';
import { wipeScoped } from '../wipe.js';
import type { WorldContext } from '../registry.js';

export const MONGO_TITLE = 'Mongo, as a replica set';

export const MONGO_OWN_DATABASES = ['admin', 'config', 'local'] as const;

export type MongoSignIn<Context> = (ctx: Context) => Promise<string>;

export const composedMongoAdmin = (compose: ComposeProject): MongoSignIn<ComposeContext> => async (ctx) => {
  const environment = await composedEnvironment(ctx, compose, 'mongodb');
  const user = environment.MONGO_INITDB_ROOT_USERNAME;
  const password = environment.MONGO_INITDB_ROOT_PASSWORD;
  if (!user || !password) throw new Error(`compose gives root's Mongo no admin to sign in as (MONGO_INITDB_ROOT_USERNAME and MONGO_INITDB_ROOT_PASSWORD in ${compose.files.join(', ')})`);
  return `${encodeURIComponent(user)}:${encodeURIComponent(password)}@`;
};

export type MongoClientMaker<Client> = (uri: string) => Client & { close(): Promise<void> };

async function signedIn<Context, Client, T>(ctx: Context, address: () => string, signIn: MongoSignIn<Context> | undefined, clientFor: MongoClientMaker<Client>, ask: (client: Client) => Promise<T>): Promise<T> {
  const as = signIn ? await signIn(ctx) : '';
  const client = clientFor(`mongodb://${as}${address()}/${as ? '?authSource=admin' : ''}`);
  try {
    return await ask(client);
  } finally {
    await client.close();
  }
}

export function mongoAnswers<Context>(address: () => string, signIn?: MongoSignIn<Context>, clientFor: MongoClientMaker<ReplicaSetClient> = mongoClientFor): (ctx: Context) => Promise<StepState> {
  return (ctx) => signedIn(ctx, address, signIn, clientFor, async (client) => {
    const problem = await replicaSetProblem(client);
    if (problem) return { done: false, why: problem };
    await ensureReplicaSet(client);
    return { done: true };
  });
}

async function databasesTaken(client: Pick<ReplicaSetClient, 'db'>, scope: WipeScope): Promise<string[]> {
  const taken = wipeScoped(scope, 'drop every database', MONGO_OWN_DATABASES);
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true }) as { databases: Array<{ name: string }> };
  return taken(databases.map((one) => one.name));
}

export function mongoWipe<Context>(address: () => string, signIn?: MongoSignIn<Context>, clientFor: MongoClientMaker<Pick<ReplicaSetClient, 'db'>> = mongoClientFor): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return (ctx, progress, scope) => signedIn(ctx, address, signIn, clientFor, async (client) => {
    const dropped = await databasesTaken(client, scope);
    for (const name of dropped) await client.db(name).command({ dropDatabase: 1 });
    const which = scope.mark === undefined ? 'every database but Mongo\'s own' : `the databases stamped ${scope.mark}`;
    progress.line(dropped.length > 0 ? `dropped ${which}: ${dropped.join(', ')}` : `${which}: none to drop`);
  });
}

export function mongoGone<Context>(address: () => string, signIn?: MongoSignIn<Context>, clientFor: MongoClientMaker<Pick<ReplicaSetClient, 'db'>> = mongoClientFor): (ctx: Context, scope: WipeScope) => Promise<StepState> {
  return (ctx, scope) => signedIn(ctx, address, signIn, clientFor, async (client) => {
    const left = await databasesTaken(client, scope);
    return left.length === 0 ? { done: true } : { done: false, why: `still there: ${left.join(', ')}` };
  });
}

export type MongoStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'wipe' | 'gone' | 'ended'>>;

export function mongoStep<Context extends ServiceContext>(provider: Provider<Context>, address: () => string, signIn?: MongoSignIn<Context>): MongoStep<Context> {
  return { ...serviceStep({ id: 'mongo', title: MONGO_TITLE, provider, answers: mongoAnswers(address, signIn) }), wipe: mongoWipe(address, signIn), gone: mongoGone(address, signIn) };
}

export const MONGO_PROCESS_CACHE_GB = 0.25;

export const MONGO_PROCESS_ENGINE = 'file_manager=(close_idle_time=5,close_scan_interval=2)';

export type MongoPlace = { binary: string; dbPath: string; port: string };

export interface MongoProcessOptions { replSet?: string; standalone?: boolean }

export function mongoPlaceOf(place: Readonly<Record<string, string>>): MongoPlace {
  const { binary, dbPath, port } = place;
  if (binary === undefined || dbPath === undefined || port === undefined) throw new Error(`a Mongo process is placed by its binary, dbPath and port; ${JSON.stringify(place)} lacks ${['binary', 'dbPath', 'port'].filter((key) => place[key] === undefined).join(', ')}`);
  return { binary, dbPath, port };
}

export interface MongoProcess extends PlacedProcess<MongoPlace> {
  uri(): string;
}

async function nearest(path: string): Promise<string> {
  for (let at = path; ; at = dirname(at)) {
    try {
      return `${path}, ${bytes(await freeAt(at))} free`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(at) === at) throw err;
    }
  }
}

const disk = async (dbPath: string): Promise<string> => `(disk where it writes: ${await nearest(dbPath)})`;

const namesPlace = (cmdline: CommandLine, dbPath: string, port?: string): boolean =>
  argumentAfter(cmdline, '--dbpath') === dbPath && (port === undefined || argumentAfter(cmdline, '--port') === port);

async function holderOf(dbPath: string, port: string): Promise<number | undefined> {
  const pid = Number((await readOr(() => readFile(join(dbPath, 'mongod.lock'), 'utf8'), gone) ?? '').trim());
  if (Number.isInteger(pid) && pid > 0 && namesPlace(await commandLineOf(pid), dbPath)) return pid;
  return processNaming((cmdline) => namesPlace(cmdline, dbPath, port));
}

export const mongodRuns = alive;

export const mongoHolderOf = (place: MongoPlace): Promise<number | undefined> => holderOf(place.dbPath, place.port);

async function stopHolder(place: MongoPlace, progress: Progress): Promise<boolean> {
  const { dbPath } = place;
  const pid = await holderOf(dbPath, place.port);
  if (pid === undefined) return false;
  await stopHeld({ name: 'mongod', pid, place: dbPath }, progress);
  return true;
}

export function mongoProcess(place: MongoPlace, options: MongoProcessOptions = {}, streams: Streams = nodeStreams): MongoProcess {
  const { binary, dbPath, port } = place;
  let mongod: ProcessProvider | undefined;
  const listeners: Array<(why: string) => void> = [];
  const started = (): ProcessProvider => {
    if (!mongod) throw new Error('the test Mongo is not started');
    return mongod;
  };
  return {
    place,
    address: () => `127.0.0.1:${port}`,
    uri: () => `mongodb://127.0.0.1:${port}/`,
    pid: () => started().pid(),
    onEnded(listener) { listeners.push(listener); },
    running: async (ctx) => (mongod ? mongod.running(ctx) : { done: false, why: 'the test Mongo is not started' }),
    async start(ctx, progress) {
      try {
        await mkdir(dbPath, { recursive: true });
      } catch (err) {
        throw new Error(`the test Mongo could not start: ${err instanceof Error ? err.message : String(err)} ${await disk(dbPath)}`, { cause: err });
      }
      mongod = processProvider({ name: 'mongod', command: binary, args: ['--port', port, '--dbpath', dbPath, ...(options.standalone ? [] : ['--replSet', options.replSet ?? 'rs0']), '--bind_ip', '127.0.0.1', '--nounixsocket', '--wiredTigerCacheSizeGB', String(MONGO_PROCESS_CACHE_GB), '--wiredTigerEngineConfigString', MONGO_PROCESS_ENGINE], env: runOwnedEnv() }, streams);
      mongod.onEnded((why) => {
        void disk(dbPath).then((where) => { for (const listener of listeners) listener(`the test Mongo ended while the run needed it: ${why} ${where}`); });
      });
      await mongod.start(ctx, progress);
    },
    async ended(ctx, progress) {
      const why = mongod ? await mongod.ended(ctx, progress) : undefined;
      if (!why) return undefined;
      return `the test Mongo could not start: ${why} ${await disk(dbPath)}`;
    },
    async ending(ctx) {
      return `the test Mongo could not start: ${await started().ending!(ctx)} ${await disk(dbPath)}`;
    },
    async stop(ctx, progress) {
      if (mongod) await mongod.remove!(ctx, progress);
      const running = mongod !== undefined;
      mongod = undefined;
      const left = running ? false : await stopHolder(place, progress);
      progress.line(running || left ? `stopped the test Mongo, its data kept in ${dbPath}` : `no test Mongo was running for ${dbPath}, its data kept`);
    },
    async remove(ctx, progress) {
      if (mongod) await mongod.remove!(ctx, progress);
      await stopHolder(place, progress);
      await rm(dbPath, { recursive: true, force: true });
      progress.line(`stopped the test Mongo and removed ${dbPath}`);
    },
  };
}

export type MongoProcessStep<Context> = MongoStep<Context> & Required<Pick<Step<Context>, 'remove'>>;

export function mongoProcessStep<Context extends ServiceContext = ServiceContext>(mongo: MongoProcess): MongoProcessStep<Context> {
  return { ...mongoStep<Context>(mongo, mongo.address), remove: (ctx, progress) => mongo.remove(ctx, progress) };
}

export const MONGO_DESCRIPTION = 'mongo';

export const mongo = defineDependency<MongoPlace>({ id: MONGO_DESCRIPTION, module: '@koala/environments/mongo', title: MONGO_TITLE, placeOf: mongoPlaceOf, step: (place) => mongoProcessStep<WorldContext>(mongoProcess(place)) });
