import { randomBytes } from 'node:crypto';
import { chmod, chown, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { connect as tlsConnect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import type { Connection } from '@temporalio/client';
import protos from '@temporalio/proto';
import { failureOf, stillDown } from '@koala/engine-core/failures';
import { nodeStreams } from '@koala/engine-core/node-processes';
import type { Streams } from '@koala/engine-core/processes';
import { withScratch } from '@koala/engine-core/files';
import { connectTemporal } from '@koala/engine-core/temporal';
import { temporalJwks, temporalToken } from '@koala/engine-core/temporal-auth';
import { temporalDial } from '@koala/engine-core/temporal-dial';
import { setUpTemporal, TEMPORAL_SYSTEM_NAMESPACE, temporalSetUpState, type TemporalSetUpConnection } from '@koala/engine-core/temporal-setup';
import { processProvider, runSteps, serviceStep, type ComposeContext, type ProcessProvider, type Progress, type Provider, type Reporter, type ServiceContext, type Step, type StepState, type WipeScope } from '@koala/provision';
import { argumentAfter, processNaming, stopHeld, type CommandLine, type PlacedProcess } from '../held.js';
import { runOwnedEnv } from '../run.js';
import { tlsInFrontOf, type TlsFront } from './tls-front.js';
import { defineDependency } from '../dependency.js';
import { wipeScoped } from '../wipe.js';
import type { WorldContext } from '../registry.js';

export const TEMPORAL_TITLE = 'Temporal, answering over TLS';

export const TEMPORAL_SUBJECT = 'koala-root-services';

export interface FilesOwner {
  uid: number;
  gid: number;
}

export interface TemporalAt {
  address: string;
  namespace: string;
  tlsDir: string;
  key: () => string;
}

const TLS_FILES = ['ca.crt', 'server.crt', 'server.key'] as const;
const SERVER_EXTENSIONS = 'subjectAltName=DNS:localhost,DNS:temporal,DNS:host.k3d.internal,DNS:host.docker.internal,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\n';

async function sizeOf(path: string): Promise<{ size: number; uid: number } | undefined> {
  try {
    return await stat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

async function tlsMissing(dir: string): Promise<string | undefined> {
  for (const file of TLS_FILES) {
    const found = await sizeOf(join(dir, file));
    if (!found || found.size === 0) return join(dir, file);
  }
  return undefined;
}

export function temporalTlsStep(dir: string, owner?: FilesOwner): Step<ComposeContext> {
  return {
    id: 'temporal-tls',
    title: 'Temporal\'s certificate, signed by a CA of its own',
    async check() {
      const missing = await tlsMissing(dir);
      if (missing) return { done: false, why: `${missing} is not there` };
      if (owner) {
        for (const file of ['', ...TLS_FILES]) {
          const found = await stat(join(dir, file));
          if (found.uid !== owner.uid) return { done: false, why: `${join(dir, file)} is not owned by ${owner.uid}, whom Temporal runs as` };
        }
      }
      return { done: true };
    },
    async apply(ctx, progress) {
      if (await tlsMissing(dir)) {
        await mkdir(dir, { recursive: true });
        await chmod(dir, 0o755);
        await withScratch('koala-temporal-tls', async (work) => {
          const openssl = (args: string[]) => ctx.commands.run({ command: 'openssl', args }, progress);
          await openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(work, 'ca.key')]);
          await openssl(['req', '-x509', '-new', '-key', join(work, 'ca.key'), '-sha256', '-days', '3650', '-subj', '/CN=Koala Temporal CA', '-out', join(dir, 'ca.crt')]);
          await openssl(['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', join(dir, 'server.key')]);
          await openssl(['req', '-new', '-key', join(dir, 'server.key'), '-subj', '/CN=temporal', '-out', join(work, 'server.csr')]);
          await writeFile(join(work, 'ext'), SERVER_EXTENSIONS);
          await openssl(['x509', '-req', '-in', join(work, 'server.csr'), '-CA', join(dir, 'ca.crt'), '-CAkey', join(work, 'ca.key'), '-CAcreateserial', '-CAserial', join(work, 'ca.srl'), '-days', '3650', '-sha256', '-extfile', join(work, 'ext'), '-out', join(dir, 'server.crt')]);
          await chmod(join(dir, 'ca.crt'), 0o644);
          await chmod(join(dir, 'server.crt'), 0o644);
          await chmod(join(dir, 'server.key'), 0o600);
          progress.line(`made Temporal's certificate, signed by a CA of its own, in ${dir}`);
        });
      }
      if (owner) {
        for (const file of ['', ...TLS_FILES]) await chown(join(dir, file), owner.uid, owner.gid);
      }
    },
  };
}

export const temporalJwksText = (key: string): string => `${JSON.stringify(temporalJwks(key))}\n`;

export async function writeTemporalJwks(target: string, key: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.new`, temporalJwksText(key), { mode: 0o644 });
  await chmod(`${target}.new`, 0o644);
  await rename(`${target}.new`, target);
}

export function temporalJwksStep(target: string, key: () => string): Step<ComposeContext> {
  return {
    id: 'temporal-jwks',
    title: 'The key Temporal checks Koala\'s tokens with',
    async check() {
      const found = await sizeOf(target);
      if (!found) return { done: false, why: `${target} is not there` };
      if (await readFile(target, 'utf8') !== temporalJwksText(key())) return { done: false, why: `${target} holds another key than the platform's Temporal key` };
      return { done: true };
    },
    async apply(_ctx, progress) {
      await writeTemporalJwks(target, key());
      progress.line(`Temporal reads Koala's public key from ${target}`);
    },
  };
}

export type TlsOpening = Pick<TLSSocket, 'end' | 'write' | 'destroy' | 'setTimeout' | 'on' | 'once'>;

export type TlsDial = (options: ConnectionOptions, secured: () => void) => TlsOpening;

function handshake(address: string, ca: Buffer, dial: TlsDial): Promise<void> {
  const split = address.lastIndexOf(':');
  return new Promise((resolve, reject) => {
    const socket = dial({ host: address.slice(0, split), port: Number(address.slice(split + 1)), ca, ALPNProtocols: ['h2'] }, () => {
      socket.end();
      resolve();
    });
    socket.once('error', reject);
  });
}

const refusedHandshake = (refused: unknown): Error => {
  const handshaking = failureOf(refused);
  return handshaking.kind === 'final' ? new Error(`Temporal's certificate is refused: ${handshaking.reason}`) : stillDown(`it takes no connections yet: ${handshaking.reason}`);
};

const HTTP2_PREFACE = Buffer.concat([Buffer.from('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n'), Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0])]);
const SETTINGS_FRAME = 4;
const OPENING_LIMIT_MS = 10_000;
const NO_GRPC_YET = 'its TLS handshake completes, but its gRPC connection did not open yet';

export function opensHttp2(address: string, ca: Buffer, dial: TlsDial): Promise<void> {
  const split = address.lastIndexOf(':');
  return new Promise((resolve, reject) => {
    let secured = false;
    let heard = Buffer.alloc(0);
    const socket = dial({ host: address.slice(0, split), port: Number(address.slice(split + 1)), ca, ALPNProtocols: ['h2'] }, () => {
      secured = true;
      socket.write(HTTP2_PREFACE);
    });
    socket.setTimeout(OPENING_LIMIT_MS, () => {
      socket.destroy();
      reject(stillDown(`${secured ? NO_GRPC_YET : 'it takes no connections yet'}: nothing came within the ${OPENING_LIMIT_MS / 1000} s a connection may take to open`));
    });
    socket.on('data', (chunk: Buffer) => {
      heard = Buffer.concat([heard, chunk]);
      if (heard.length < 9) return;
      socket.destroy();
      if (heard[3] === SETTINGS_FRAME) resolve();
      else reject(stillDown(`${NO_GRPC_YET}: its first frame is not HTTP/2's settings`));
    });
    socket.once('error', (err) => reject(secured ? stillDown(`${NO_GRPC_YET}: ${err.message}`) : refusedHandshake(err)));
    socket.once('close', () => reject(stillDown(`${NO_GRPC_YET}: it closed the connection after the handshake`)));
  });
}

export async function whyNotConnected(address: string, ca: Buffer, err: unknown, dial: TlsDial): Promise<Error> {
  const connecting = failureOf(err);
  if (connecting.kind === 'final') return err instanceof Error ? err : new Error(String(err));
  try {
    await handshake(address, ca, dial);
  } catch (refused) {
    return refusedHandshake(refused);
  }
  return stillDown(`${NO_GRPC_YET}: ${connecting.reason}`);
}

export const TEMPORAL_SYSTEM_QUEUE = 'temporal-sys-tq-scanner-taskqueue-0';

export const dialOf = (temporal: TemporalAt, role?: 'read') => temporalDial(TEMPORAL_SUBJECT, { temporal: { address: temporal.address, namespace: temporal.namespace, caPath: join(temporal.tlsDir, 'ca.crt') }, keys: { temporal: temporal.key() } }, role);

export const systemAdmin = (temporal: TemporalAt): string => temporalToken(temporal.key(), { subject: TEMPORAL_SUBJECT, namespace: TEMPORAL_SYSTEM_NAMESPACE, role: 'admin' });

export function temporalAnswers(temporal: TemporalAt): () => Promise<StepState> {
  return async () => {
    const dial = dialOf(temporal, 'read');
    await opensHttp2(temporal.address, Buffer.from(dial.tls.ca), tlsConnect);
    let connection: Connection;
    try {
      connection = await connectTemporal(dial, 'client');
    } catch (err) {
      throw await whyNotConnected(temporal.address, Buffer.from(dial.tls.ca), err, tlsConnect);
    }
    try {
      await connection.workflowService.getSystemInfo({});
      const system = temporalToken(temporal.key(), { subject: TEMPORAL_SUBJECT, namespace: TEMPORAL_SYSTEM_NAMESPACE, role: 'read' });
      const { pollers } = await connection.withApiKey(system, () => connection.workflowService.describeTaskQueue({
        namespace: TEMPORAL_SYSTEM_NAMESPACE,
        taskQueue: { name: TEMPORAL_SYSTEM_QUEUE },
        taskQueueType: protos.temporal.api.enums.v1.TaskQueueType.TASK_QUEUE_TYPE_WORKFLOW,
      }));
      return pollers.length > 0 ? { done: true } : { done: false, why: `its frontend answers, but its system worker does not poll ${TEMPORAL_SYSTEM_QUEUE} yet` };
    } finally {
      await connection.close();
    }
  };
}

export interface TemporalNamespaces extends TemporalSetUpConnection {
  workflowService: TemporalSetUpConnection['workflowService'] & { listNamespaces(request: protos.temporal.api.workflowservice.v1.IListNamespacesRequest): Promise<NamespacesPage> };
  operatorService: TemporalSetUpConnection['operatorService'] & { deleteNamespace(request: protos.temporal.api.operatorservice.v1.IDeleteNamespaceRequest): Promise<unknown> };
  close(): Promise<void>;
}

export type TemporalConnect = (temporal: TemporalAt) => Promise<TemporalNamespaces>;

export const connectedTo: TemporalConnect = (temporal) => connectTemporal(dialOf(temporal), 'client');

async function onTemporal<T>(temporal: TemporalAt, connect: TemporalConnect, ask: (connection: TemporalNamespaces) => Promise<T>): Promise<T> {
  const connection = await connect(temporal);
  try {
    return await ask(connection);
  } finally {
    await connection.close();
  }
}

export function temporalSetUpStep<Context>(temporal: TemporalAt, connect: TemporalConnect = connectedTo): Step<Context> {
  return {
    id: 'temporal-setup',
    title: `Temporal's namespace ${temporal.namespace} and the search attributes Koala uses`,
    check: () => onTemporal(temporal, connect, async (connection) => {
      const state = await temporalSetUpState(connection, temporal.namespace);
      return state.done ? { done: true } : { done: false, why: state.missing };
    }),
    apply: (_ctx, progress) => onTemporal(temporal, connect, (connection) => setUpTemporal(connection, temporal.namespace, temporal.key(), TEMPORAL_SUBJECT, (line) => progress.line(line))),
  };
}

const { NamespaceState } = protos.temporal.api.enums.v1;

export interface NamespacesPage {
  namespaces: ReadonlyArray<{ namespaceInfo?: { name?: string | null; state?: protos.temporal.api.enums.v1.NamespaceState | null } | null }>;
  nextPageToken: Uint8Array;
}

export interface HeldNamespace {
  name: string;
  state: protos.temporal.api.enums.v1.NamespaceState;
}

export function heldOn(page: NamespacesPage): { namespaces: HeldNamespace[]; next?: Uint8Array } {
  const namespaces = page.namespaces.flatMap((one) => (one.namespaceInfo?.name ? [{ name: one.namespaceInfo.name, state: one.namespaceInfo.state ?? NamespaceState.NAMESPACE_STATE_UNSPECIFIED }] : []));
  return page.nextPageToken.length > 0 ? { namespaces, next: page.nextPageToken } : { namespaces };
}

async function namespacesHeld(connection: TemporalNamespaces): Promise<HeldNamespace[]> {
  const namespaces: HeldNamespace[] = [];
  let next: Uint8Array | undefined;
  do {
    const page = heldOn(await connection.workflowService.listNamespaces({ pageSize: 100, namespaceFilter: { includeDeleted: true }, ...(next ? { nextPageToken: next } : {}) }));
    namespaces.push(...page.namespaces);
    next = page.next;
  } while (next);
  return namespaces;
}

const stillHeld = (namespace: HeldNamespace): string => (namespace.state === NamespaceState.NAMESPACE_STATE_DELETED
  ? `${namespace.name} is deleted, and Temporal's deleter has not finished with it`
  : `${namespace.name} is still ${namespace.state === NamespaceState.NAMESPACE_STATE_DEPRECATED ? 'deprecated' : 'registered'}`);

export async function namespacesGone(connection: TemporalNamespaces, taken: (names: readonly string[]) => string[]): Promise<StepState> {
  const held = await namespacesHeld(connection);
  const left = new Set(taken(held.map((one) => one.name)));
  const still = held.filter((one) => left.has(one.name)).map(stillHeld);
  return still.length === 0 ? { done: true } : { done: false, why: still.join('; ') };
}

const takenBy = (scope: WipeScope): ((names: readonly string[]) => string[]) => wipeScoped(scope, 'delete every namespace', [TEMPORAL_SYSTEM_NAMESPACE]);

export function temporalWipe<Context>(temporal: TemporalAt, connect: TemporalConnect = connectedTo): (ctx: Context, progress: Progress, scope: WipeScope) => Promise<void> {
  return async (_ctx, progress, scope) => {
    const taken = takenBy(scope);
    await onTemporal(temporal, connect, async (connection) => {
      const system = systemAdmin(temporal);
      const held = await connection.withApiKey(system, () => namespacesHeld(connection));
      const deleted = taken(held.filter((one) => one.state !== NamespaceState.NAMESPACE_STATE_DELETED).map((one) => one.name));
      for (const namespace of deleted) await connection.withApiKey(system, () => connection.operatorService.deleteNamespace({ namespace }));
      const which = scope.mark === undefined ? 'every namespace but Temporal\'s own' : `the namespaces stamped ${scope.mark}`;
      progress.line(deleted.length > 0 ? `deleted ${which}: ${deleted.join(', ')}` : `${which}: none to delete`);
    });
  };
}

export function temporalGone<Context>(temporal: TemporalAt, connect: TemporalConnect = connectedTo): (ctx: Context, scope: WipeScope) => Promise<StepState> {
  return (_ctx, scope) => {
    const taken = takenBy(scope);
    return onTemporal(temporal, connect, (connection) => connection.withApiKey(systemAdmin(temporal), () => namespacesGone(connection, taken)));
  };
}

export type TemporalStep<Context> = Step<Context> & Required<Pick<Step<Context>, 'wipe' | 'gone' | 'restore' | 'ended'>>;

const wipedThenRestored = <Context>(temporal: TemporalAt, connect: TemporalConnect): Required<Pick<Step<Context>, 'wipe' | 'gone' | 'restore'>> => {
  const setUp = temporalSetUpStep<Context>(temporal, connect);
  return {
    wipe: temporalWipe(temporal, connect),
    gone: temporalGone(temporal, connect),
    async restore(ctx, progress) {
      if (!(await setUp.check(ctx, progress)).done) await setUp.apply(ctx, progress);
    },
  };
};

export function temporalStep<Context extends ServiceContext>(provider: Provider<Context>, temporal: TemporalAt, connect: TemporalConnect = connectedTo): TemporalStep<Context> {
  return { ...serviceStep({ id: 'temporal', title: TEMPORAL_TITLE, provider, answers: temporalAnswers(temporal) }), ...wipedThenRestored<Context>(temporal, connect) };
}

export type TemporalProcessPlace = { binary: string; folder: string; port: string; front: string };

const PLACE_KEYS = ['binary', 'folder', 'port', 'front'] as const;

export function temporalPlaceOf(place: Readonly<Record<string, string>>): TemporalProcessPlace {
  const { binary, folder, port, front } = place;
  if (binary === undefined || folder === undefined || port === undefined || front === undefined) throw new Error(`a Temporal process is placed by its binary, folder, port and TLS front's port; ${JSON.stringify(place)} lacks ${PLACE_KEYS.filter((key) => place[key] === undefined).join(', ')}`);
  return { binary, folder, port, front };
}

export const TEMPORAL_PROCESS_NAMESPACE = 'default';

const databaseOf = (folder: string): string => join(folder, 'temporal.db');
const tlsDirOf = (folder: string): string => join(folder, 'tls');

const namesPlace = (cmdline: CommandLine, place: TemporalProcessPlace): boolean =>
  cmdline.includes('start-dev') && argumentAfter(cmdline, '--db-filename') === databaseOf(place.folder) && argumentAfter(cmdline, '--port') === place.port;

export const temporalHolderOf = (place: TemporalProcessPlace): Promise<number | undefined> => processNaming((cmdline) => namesPlace(cmdline, place));

async function stopHolder(place: TemporalProcessPlace, progress: Progress): Promise<boolean> {
  const pid = await temporalHolderOf(place);
  if (pid === undefined) return false;
  await stopHeld({ name: 'Temporal', pid, place: place.folder }, progress);
  return true;
}

export interface TemporalProcess extends PlacedProcess<TemporalProcessPlace> {
  at: TemporalAt;
  tlsAddress(): string;
  caPath(): string;
}

const fronts = new Map<string, TlsFront>();

async function closeFront(folder: string): Promise<void> {
  const front = fronts.get(folder);
  fronts.delete(folder);
  await front?.close();
}

export type TemporalSettings = Readonly<Record<string, string | number | boolean>>;

const settingArgs = (settings: TemporalSettings): string[] =>
  Object.entries(settings).flatMap(([name, value]) => ['--dynamic-config-value', `${name}=${JSON.stringify(value)}`]);

export function temporalProcess(place: TemporalProcessPlace, streams: Streams = nodeStreams, front: typeof tlsInFrontOf = tlsInFrontOf, settings: TemporalSettings = {}): TemporalProcess {
  const { binary, folder, port } = place;
  const key = randomBytes(32).toString('hex');
  let server: ProcessProvider | undefined;
  const listeners: Array<(why: string) => void> = [];
  const started = (): ProcessProvider => {
    if (!server) throw new Error('the test Temporal is not started');
    return server;
  };
  const halt = async (ctx: ServiceContext, progress: Progress): Promise<boolean> => {
    const ours = server !== undefined;
    if (server) await server.remove!(ctx, progress);
    server = undefined;
    await closeFront(folder);
    return ours;
  };
  return {
    place,
    at: { address: `127.0.0.1:${place.front}`, namespace: TEMPORAL_PROCESS_NAMESPACE, tlsDir: tlsDirOf(folder), key: () => key },
    address: () => `127.0.0.1:${port}`,
    tlsAddress: () => `127.0.0.1:${place.front}`,
    caPath: () => join(tlsDirOf(folder), 'ca.crt'),
    pid: () => started().pid(),
    onEnded(listener) { listeners.push(listener); },
    running: async (ctx) => (server && fronts.has(folder) ? server.running(ctx) : { done: false, why: 'the test Temporal is not started' }),
    async start(ctx, progress) {
      await mkdir(folder, { recursive: true });
      server = processProvider({ name: 'temporal', command: binary, args: ['server', 'start-dev', '--ip', '127.0.0.1', '--port', port, '--headless', '--log-level', 'warn', '--db-filename', databaseOf(folder), ...settingArgs(settings)], env: { ...runOwnedEnv(), TEMPORAL_VERSION_CHECK_DISABLED: '1' } }, streams);
      server.onEnded((why) => { for (const listener of listeners) listener(`the test Temporal ended while the run needed it: ${why}`); });
      await server.start(ctx, progress);
      const tlsDir = tlsDirOf(folder);
      fronts.set(folder, await front(`127.0.0.1:${port}`, { cert: await readFile(join(tlsDir, 'server.crt'), 'utf8'), key: await readFile(join(tlsDir, 'server.key'), 'utf8') }, Number(place.front)));
    },
    async ended(ctx, progress) {
      const why = server ? await server.ended(ctx, progress) : undefined;
      return why ? `the test Temporal could not start: ${why}` : undefined;
    },
    async ending(ctx) {
      return `the test Temporal could not start: ${await started().ending!(ctx)}`;
    },
    async stop(ctx, progress) {
      const ours = await halt(ctx, progress);
      const left = ours ? false : await stopHolder(place, progress);
      progress.line(ours || left ? `stopped the test Temporal, its data kept in ${folder}` : `no test Temporal was running for ${folder}, its data kept`);
    },
    async remove(ctx, progress) {
      await halt(ctx, progress);
      await stopHolder(place, progress);
      await rm(folder, { recursive: true, force: true });
      progress.line(`stopped the test Temporal and removed ${folder}`);
    },
  };
}

const forwarding = (progress: Progress): Reporter => ({
  started: () => undefined,
  alreadyDone: () => undefined,
  line: (_step, text) => progress.line(text),
  done: () => undefined,
  failed: () => undefined,
});

export function stepsAsOne<Context>(parts: readonly Step<Context>[]): Pick<Step<Context>, 'check' | 'apply'> {
  return {
    async check(ctx, progress) {
      for (const part of parts) {
        const state = await part.check(ctx, progress);
        if (!state.done) return { done: false, why: `${part.title}: ${state.why}` };
      }
      return { done: true };
    },
    apply: (ctx, progress) => runSteps(parts, ctx, forwarding(progress)),
  };
}

export type TemporalProcessStep<Context> = TemporalStep<Context> & Required<Pick<Step<Context>, 'remove'>>;

export function temporalProcessStep<Context extends ComposeContext = ComposeContext>(temporal: TemporalProcess): TemporalProcessStep<Context> {
  return {
    id: 'temporal',
    title: `${TEMPORAL_TITLE}, with its namespace ${temporal.at.namespace}`,
    ...stepsAsOne<Context>([temporalTlsStep(temporal.at.tlsDir), temporalStep<Context>(temporal, temporal.at), temporalSetUpStep<Context>(temporal.at)]),
    ...wipedThenRestored<Context>(temporal.at, connectedTo),
    ended: (ctx, progress) => temporal.ended(ctx, progress),
    remove: (ctx, progress) => temporal.remove(ctx, progress),
  };
}

export const TEMPORAL_DESCRIPTION = 'temporal';

export const temporal = defineDependency<TemporalProcessPlace>({ id: TEMPORAL_DESCRIPTION, module: '@koala/environments/temporal', title: `${TEMPORAL_TITLE}, with its namespace`, placeOf: temporalPlaceOf, step: (place) => temporalProcessStep<WorldContext>(temporalProcess(place)) });
