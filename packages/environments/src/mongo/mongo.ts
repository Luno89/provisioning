import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bytes, composedEnvironment, freeAt, processProvider, serviceStep, waiting, waitUntil, type ComposeContext, type ComposeProject, type ProcessProvider, type Progress, type Provider, type ServiceContext, type Step, type StepState, type WipeScope } from '@koala/provision';
import { mongoClientFor } from './client.js';
import { ensureReplicaSet, replicaSetProblem } from './replica-set.js';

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

async function signedIn<Context, T>(ctx: Context, address: () => string, signIn: MongoSignIn<Context> | undefined, ask: (client: ReturnType<typeof mongoClientFor>) => Promise<T>): Promise<T> {
  const as = signIn ? await signIn(ctx) : '';
  const client = mongoClientFor(`mongodb://${as}${address()}/${as ? '?authSource=admin' : ''}`);
  try {
    return await ask(client);
  } finally {
    await client.close();
  }
}

export function mongoAnswers<Context>(address: () => string, signIn?: MongoSignIn<Context>): (ctx: Context) => Promise<StepState> {
  return (ctx) => signedIn(ctx, address, signIn, async (client) => {
    const problem = await replicaSetProblem(client);
    if (problem) return { done: false, why: problem };
    await ensureReplicaSet(client);
    return { done: true };
  });
}

const isOwn = (name: string): boolean => (MONGO_OWN_DATABASES as readonly string[]).includes(name);

export function mongoWipe<Context>(address: () => string, signIn?: MongoSignIn<Context>): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return (ctx, progress, scope) => signedIn(ctx, address, signIn, async (client) => {
    if (scope.mark === '') throw new Error('a wipe scoped by an empty stamp would drop every database; name the stamp, or no scope to wipe everything');
    const { databases } = await client.db('admin').admin().listDatabases({ nameOnly: true });
    const dropped = databases.map((one) => one.name).filter((name) => !isOwn(name) && (scope.mark === undefined || name.startsWith(scope.mark)));
    for (const name of dropped) await client.db(name).dropDatabase();
    const which = scope.mark === undefined ? 'every database but Mongo\'s own' : `the databases stamped ${scope.mark}`;
    progress.line(dropped.length > 0 ? `dropped ${which}: ${dropped.join(', ')}` : `${which}: none to drop`);
  });
}

export type MongoStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'wipe'>>;

export function mongoStep<Context extends ServiceContext>(provider: Provider<Context>, address: () => string, signIn?: MongoSignIn<Context>): MongoStep<Context> {
  return { ...serviceStep({ id: 'mongo', title: MONGO_TITLE, provider, answers: mongoAnswers(address, signIn) }), wipe: mongoWipe(address, signIn) };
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

export interface MongoProcess extends Provider<ServiceContext> {
  place: MongoPlace;
  address(): string;
  uri(): string;
  pid(): number;
  onEnded(listener: (why: string) => void): void;
  stop(ctx: ServiceContext, progress: Progress): Promise<void>;
  remove(ctx: ServiceContext, progress: Progress): Promise<void>;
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

const absent = (err: unknown): boolean => ['ENOENT', 'ESRCH'].includes((err as NodeJS.ErrnoException).code ?? '');

async function readOrNone(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if (absent(err)) return undefined;
    throw err;
  }
}

const namesPlace = (cmdline: readonly string[], dbPath: string, port?: string): boolean => {
  const at = cmdline.indexOf('--dbpath');
  if (at < 0 || cmdline[at + 1] !== dbPath) return false;
  return port === undefined || cmdline[cmdline.indexOf('--port') + 1] === port;
};

async function holderOf(dbPath: string, port: string): Promise<number | undefined> {
  const pid = Number((await readOrNone(join(dbPath, 'mongod.lock')) ?? '').trim());
  if (Number.isInteger(pid) && pid > 0 && namesPlace((await readOrNone(`/proc/${pid}/cmdline`))?.split('\0') ?? [], dbPath)) return pid;
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const cmdline = (await readOrNone(`/proc/${name}/cmdline`))?.split('\0') ?? [];
    if (namesPlace(cmdline, dbPath, port)) return Number(name);
  }
  return undefined;
}

export async function mongodRuns(pid: number): Promise<boolean> {
  const stat = await readOrNone(`/proc/${pid}/stat`);
  return stat !== undefined && stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
}

async function stopHolder(ctx: ServiceContext, place: MongoPlace, progress: Progress): Promise<boolean> {
  const { dbPath } = place;
  const pid = await holderOf(dbPath, place.port);
  if (pid === undefined) return false;
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
  await waitUntil(`mongod ${pid}, which holds ${dbPath}, to stop`, async () => ((await mongodRuns(pid)) ? waiting(`mongod ${pid} still runs`) : true), undefined, ctx.wait);
  progress.line(`stopped mongod ${pid}, which held ${dbPath}`);
  return true;
}

export function mongoProcess(place: MongoPlace, options: MongoProcessOptions = {}): MongoProcess {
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
      mongod = processProvider({ name: 'mongod', command: binary, args: ['--port', port, '--dbpath', dbPath, ...(options.standalone ? [] : ['--replSet', options.replSet ?? 'rs0']), '--bind_ip', '127.0.0.1', '--nounixsocket', '--wiredTigerCacheSizeGB', String(MONGO_PROCESS_CACHE_GB), '--wiredTigerEngineConfigString', MONGO_PROCESS_ENGINE] });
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
      const left = running ? false : await stopHolder(ctx, place, progress);
      progress.line(running || left ? `stopped the test Mongo, its data kept in ${dbPath}` : `no test Mongo was running for ${dbPath}, its data kept`);
    },
    async remove(ctx, progress) {
      if (mongod) await mongod.remove!(ctx, progress);
      await stopHolder(ctx, place, progress);
      await rm(dbPath, { recursive: true, force: true });
      progress.line(`stopped the test Mongo and removed ${dbPath}`);
    },
  };
}

export type MongoProcessStep<Context> = MongoStep<Context> & Required<Pick<Step<Context>, 'remove'>>;

export function mongoProcessStep<Context extends ServiceContext = ServiceContext>(mongo: MongoProcess): MongoProcessStep<Context> {
  return { ...mongoStep<Context>(mongo, () => mongo.address()), remove: (ctx, progress) => mongo.remove(ctx, progress) };
}

export const MONGO_DESCRIPTION = 'mongo';

export const mongoDescription = <Context extends ServiceContext = ServiceContext>(place: Readonly<Record<string, string>>): MongoProcessStep<Context> => mongoProcessStep<Context>(mongoProcess(mongoPlaceOf(place)));
