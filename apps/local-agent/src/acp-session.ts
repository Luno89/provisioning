import { ScopeError } from '@koala/engine-core';
import { ignore } from '@koala/engine-core/failures';
import { ProcessNotStarted, type Followed } from '@koala/engine-core/processes';
import type { AgentSignInMethod } from '@koala/engine-core/external-agent';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import {
  ClientSideConnection, ndJsonStream, PROTOCOL_VERSION, RequestError,
  type McpServer, type PermissionOptionKind, type RequestPermissionResponse, type SessionConfigOption, type StopReason,
} from '@agentclientprotocol/sdk';
import { AgentEvents, type AgentEvent, type ToolState } from './acp-events.js';
import { agentEnv, signInReach } from './agent-reach.js';
import { confined, type Confined } from './confinement.js';
import { containedPath, notHidden, readContained, writeContained } from './workspace-path.js';

export const STDERR_LINES = 40;
export const CLOSE_GRACE_MS = 3000;
export const EXIT_WAIT_MS = 1000;

export interface AcpLaunch {
  command: string;
  args: string[];
  env?: Record<string, string> | undefined;
  signIn?: string | undefined;
  signInFolder?: string | undefined;
  hides?: readonly string[] | undefined;
}

export interface AgentStart {
  agent?: string | undefined;
  confined?: Confined | undefined;
}

export interface AgentIdentity {
  name: string;
  title?: string | undefined;
  version?: string | undefined;
}

export interface PermissionAsk {
  tool: ToolState;
  options: { optionId: string; name: string; kind: PermissionOptionKind }[];
}

export type PermissionAnswer = { optionId: string } | { cancelled: true };

export interface SessionModes {
  current: string;
  available: { id: string; name: string; description?: string | undefined }[];
}

export interface AgentModels {
  configId: string;
  current: string;
  available: { id: string; name: string }[];
}

export function modelsOf(options: readonly SessionConfigOption[] | null | undefined): AgentModels | undefined {
  const option = (options ?? []).find((entry) => entry.type === 'select' && (entry.category === 'model' || entry.id === 'model'));
  if (!option || option.type !== 'select') return undefined;
  const flat = option.options.flatMap((entry) => ('options' in entry ? entry.options : [entry]));
  return { configId: option.id, current: option.currentValue, available: flat.map((entry) => ({ id: entry.value, name: entry.name })) };
}

export const modelName = (models: AgentModels | undefined): string | undefined =>
  models ? models.available.find((entry) => entry.id === models.current)?.name ?? models.current : undefined;

export interface AcpSessionOptions extends AgentStart {
  launch: AcpLaunch;
  cwd: string;
  mcpServers?: McpServer[] | undefined;
  resume?: string | undefined;
  onEvent: (event: AgentEvent) => void;
  onPermission: (ask: PermissionAsk) => Promise<PermissionAnswer>;
  signal?: AbortSignal | undefined;
}

export interface AcpSession {
  identity: AgentIdentity;
  sessionId: string;
  resumed: boolean;
  modes: SessionModes | undefined;
  models: AgentModels | undefined;
  prompt(text: string): Promise<{ stopReason: StopReason }>;
  setMode(modeId: string): Promise<void>;
  setModel(modelId: string): Promise<AgentModels>;
  cancel(): Promise<void>;
  close(): Promise<void>;
  kill(): Promise<void>;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

export class AcpSessionError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(stderr ? `${message}\n${stderr}` : message);
  }
}

const INTERNAL_ERROR = -32603;

export function requestErrorSaid(err: RequestError): string {
  const data: unknown = err.data;
  const record = typeof data === 'object' && data !== null ? data as Record<string, unknown> : undefined;
  const details = typeof data === 'string' && data ? data
    : typeof record?.details === 'string' && record.details ? record.details
      : typeof record?.message === 'string' && record.message ? record.message
        : record && Object.keys(record).length > 0 ? JSON.stringify(record) : undefined;
  if (!details) return err.message;
  return err.code === INTERNAL_ERROR ? details : `${err.message}: ${details}`;
}

export function sessionErrorSaid(err: unknown, stderr: readonly string[]): string {
  const printed = stderr.join('\n').trim();
  if (err instanceof RequestError) {
    const said = requestErrorSaid(err);
    return err.code === INTERNAL_ERROR && said === err.message && printed ? printed : said;
  }
  if (err instanceof AcpSessionError) return err.stderr.trim() || err.message;
  if (printed) return printed;
  return err instanceof Error ? err.message : String(err);
}

export const insideRoot =(root: string, target: string): string | undefined => {
  const resolved = path.resolve(root, target);
  const base = path.resolve(root);
  return resolved === base || resolved.startsWith(`${base}${path.sep}`) ? resolved : undefined;
};

const sliceLines = (text: string, line: number | null | undefined, limit: number | null | undefined): string => {
  if (!line && !limit) return text;
  const lines = text.split('\n');
  const start = Math.max(0, (line ?? 1) - 1);
  return lines.slice(start, limit ? start + limit : undefined).join('\n');
};

type Exit = { code: number | null; signal: NodeJS.Signals | null };

interface AgentChild {
  running: Followed;
  stderr: string[];
  exited: Promise<Exit>;
  spawnFailed: Promise<never>;
  stream: ReturnType<typeof ndJsonStream>;
  listen(line: (said: string) => void): () => void;
  stop(): Promise<void>;
  kill(): Promise<void>;
}

const SIGN_IN_LINK = /https?:\/\/\S+/;
const METHOD_NOT_FOUND = -32601;

async function signedInWith(connection: ClientSideConnection): Promise<string | undefined> {
  try {
    const { type } = await connection.extMethod('authentication/status', {});
    return typeof type === 'string' ? type : undefined;
  } catch (err) {
    if (err instanceof RequestError && err.code === METHOD_NOT_FOUND) return undefined;
    throw err;
  }
}

async function signIn(connection: ClientSideConnection, launch: AcpLaunch, child: Pick<AgentChild, 'listen'>, linked: (url: string) => void): Promise<void> {
  if (!launch.signIn) return;
  const shown = new Set<string>();
  const unlisten = child.listen((said) => {
    const url = SIGN_IN_LINK.exec(said)?.[0];
    if (!url || shown.has(url)) return;
    shown.add(url);
    linked(url);
  });
  try {
    if (await signedInWith(connection) !== launch.signIn) await connection.authenticate({ methodId: launch.signIn });
  } catch (err) {
    throw new Error(`${launch.command} could not sign in with ${launch.signIn}: ${err instanceof RequestError ? requestErrorSaid(err) : (err as Error).message}`);
  } finally {
    unlisten();
  }
}

function openToAgent(real: string, wanted: string, hides: readonly string[]): string {
  try {
    return notHidden(real, wanted, hides);
  } catch (err) {
    throw RequestError.invalidParams({ path: wanted }, (err as Error).message);
  }
}

async function heldInside<T>({ cwd, launch }: Pick<AcpSessionOptions, 'cwd' | 'launch'>, wanted: string, use: (real: string) => Promise<T>): Promise<T> {
  const refused = (): Error => RequestError.invalidParams({ path: wanted }, `${wanted} is outside the session's folder`);
  const inside = insideRoot(cwd, wanted);
  if (!inside) throw refused();
  try {
    return await use(openToAgent(await containedPath(cwd, inside, wanted), wanted, launch.hides ?? []));
  } catch (err) {
    throw err instanceof ScopeError ? refused() : err;
  }
}

function startAgent(launch: AcpLaunch, cwd: string, { agent, confined: confining = confined }: AgentStart): AgentChild {
  const streams = confining({ workspace: cwd, keeps: signInReach(agent, launch, process.env, os.homedir()), hides: launch.hides ?? [] });
  const toAgent = new PassThrough();
  const fromAgent = new Readable({ read: () => undefined });
  const stderr: string[] = [];
  const listeners = new Set<(said: string) => void>();
  const running = streams.start({ command: launch.command, args: launch.args, cwd, env: agentEnv(agent, launch) }, {
    input: toAgent,
    heard: {
      stdout: (chunk) => { fromAgent.push(Buffer.from(chunk, 'utf8')); },
      stderr: (chunk) => {
        const lines = chunk.split('\n').filter(Boolean);
        stderr.push(...lines);
        if (stderr.length > STDERR_LINES) stderr.splice(0, stderr.length - STDERR_LINES);
        for (const line of lines) for (const listener of listeners) listener(line);
      },
    },
  });
  const spawnFailed = running.ended.then(
    (): Promise<never> => new Promise<never>(() => undefined),
    (err: unknown): never => {
      throw new AcpSessionError(err instanceof ProcessNotStarted ? `could not start ${launch.command}: ${err.reason}` : (err as Error).message, '');
    },
  );
  void running.ended.finally(() => { fromAgent.push(null); }).catch(ignore('a failed start reaches the session through spawnFailed'));
  const exited = running.exited.then(
    (end): Exit => ({ code: end.signal !== undefined ? null : end.code, signal: (end.signal ?? null) as NodeJS.Signals | null }),
    (): Promise<Exit> => new Promise<Exit>(() => undefined),
  );
  const stream = ndJsonStream(
    Writable.toWeb(toAgent) as WritableStream<Uint8Array>,
    Readable.toWeb(fromAgent) as ReadableStream<Uint8Array>,
  );
  const stop = async (): Promise<void> => {
    running.stop('SIGTERM');
    const timer = setTimeout(() => running.stop('SIGKILL'), CLOSE_GRACE_MS);
    await Promise.race([exited, spawnFailed.catch(ignore('a program that never started has nothing to stop'))]);
    clearTimeout(timer);
  };
  const kill = async (): Promise<void> => {
    running.stop('SIGKILL');
    await Promise.race([exited, spawnFailed.catch(ignore('a program that never started has nothing to kill'))]);
  };
  const listen = (line: (said: string) => void): (() => void) => {
    listeners.add(line);
    return () => { listeners.delete(line); };
  };
  return { running, stderr, exited, spawnFailed, stream, listen, stop, kill };
}

export async function openAcpSession(options: AcpSessionOptions): Promise<AcpSession> {
  const child = startAgent(options.launch, options.cwd, options);
  const { stderr, exited, spawnFailed, stream, stop, kill } = child;
  const endedEarly = exited.then(({ code, signal }) => {
    throw new AcpSessionError(`${options.launch.command} exited (${signal ?? code}) before the session opened`, stderr.join('\n'));
  });
  const stopped = new Promise<never>((_resolve, reject) => {
    const refuse = () => reject(new AcpSessionError(`${options.launch.command} was stopped before its session opened`, ''));
    if (options.signal?.aborted) refuse();
    options.signal?.addEventListener('abort', refuse, { once: true });
  });

  const events = new AgentEvents();
  const pending = new Set<(answer: RequestPermissionResponse) => void>();
  let replaying = false;
  let sessionId = '';

  const connection = new ClientSideConnection(() => ({
    async sessionUpdate(notification) {
      if (replaying || notification.sessionId !== sessionId) return;
      const event = events.read(notification.update);
      if (event) options.onEvent(event);
    },
    async requestPermission(request) {
      const seen = events.read({ sessionUpdate: 'tool_call_update', ...request.toolCall });
      const tool = seen?.type === 'tool' ? seen.tool : events.tool(request.toolCall.toolCallId)!;
      return new Promise<RequestPermissionResponse>((resolve) => {
        const settle = (answer: RequestPermissionResponse) => {
          if (!pending.delete(settle)) return;
          resolve(answer);
        };
        pending.add(settle);
        options.onPermission({ tool, options: request.options.map(({ optionId, name, kind }) => ({ optionId, name, kind })) }).then(
          (answer) => settle('cancelled' in answer ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId: answer.optionId } }),
          () => settle({ outcome: { outcome: 'cancelled' } }),
        );
      });
    },
    async readTextFile({ path: wanted, line, limit }) {
      return { content: sliceLines(await heldInside(options, wanted, readContained), line, limit) };
    },
    async writeTextFile({ path: wanted, content }) {
      await heldInside(options, wanted, (real) => writeContained(real, content));
      return {};
    },
  }), stream);

  const open = async () => {
    const init = await connection.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
      clientInfo: { name: 'koala-local-agent', version: '1.0.0' },
    });
    await signIn(connection, options.launch, child, (url) => options.onEvent({ type: 'sign-in', url }));
    const mcp = init.agentCapabilities?.mcpCapabilities;
    const mcpServers = (options.mcpServers ?? []).filter((server) => !('type' in server) || (server.type === 'http' && mcp?.http) || (server.type === 'sse' && mcp?.sse));
    if (options.resume && init.agentCapabilities?.loadSession) {
      sessionId = options.resume;
      replaying = true;
      const loaded = await connection.loadSession({ sessionId: options.resume, cwd: options.cwd, mcpServers }).finally(() => { replaying = false; });
      return { init, sessionId: options.resume, modes: loaded?.modes, configOptions: loaded?.configOptions, resumed: true };
    }
    const created = await connection.newSession({ cwd: options.cwd, mcpServers });
    sessionId = created.sessionId;
    return { init, sessionId: created.sessionId, modes: created.modes, configOptions: created.configOptions, resumed: false };
  };

  let opened: Awaited<ReturnType<typeof open>>;
  try {
    opened = await Promise.race([open(), spawnFailed, endedEarly, stopped]);
  } catch (err) {
    await (options.signal?.aborted ? kill() : stop());
    if (err instanceof AcpSessionError) throw err;
    throw new AcpSessionError(err instanceof RequestError ? requestErrorSaid(err) : (err as Error).message, stderr.join('\n'));
  } finally {
    void stopped.catch(ignore('only the opening raced it; a run stopped after it opened closes the session itself'));
  }
  void spawnFailed.catch(ignore('only the opening raced it, and the session follows the child through exited from here'));
  void endedEarly.catch(ignore('only the opening raced it, and the session follows the child through exited from here'));

  const info = opened.init.agentInfo;
  const releasePending = () => {
    for (const settle of [...pending]) settle({ outcome: { outcome: 'cancelled' } });
  };

  let models = modelsOf(opened.configOptions);
  return {
    identity: { name: info?.name ?? options.launch.command, ...(info?.title ? { title: info.title } : {}), ...(info?.version ? { version: info.version } : {}) },
    sessionId: opened.sessionId,
    resumed: opened.resumed,
    modes: opened.modes
      ? { current: opened.modes.currentModeId, available: opened.modes.availableModes.map((mode) => ({ id: mode.id, name: mode.name, ...(mode.description ? { description: mode.description } : {}) })) }
      : undefined,
    async prompt(text) {
      try {
        const reply = await connection.prompt({ sessionId, prompt: [{ type: 'text', text }] });
        return { stopReason: reply.stopReason };
      } catch (err) {
        const ended = await Promise.race([exited, new Promise<undefined>((resolve) => setTimeout(resolve, EXIT_WAIT_MS, undefined))]);
        if (ended) throw new AcpSessionError(`${options.launch.command} exited (${ended.signal ?? ended.code}) during the turn`, stderr.join('\n'));
        if (err instanceof RequestError) throw new Error(`${info?.name ?? options.launch.command} could not take the turn: ${requestErrorSaid(err)}`);
        throw err;
      }
    },
    get models() {
      return models;
    },
    async setModel(modelId) {
      if (!models) throw new Error(`${options.launch.command} offers no choice of model`);
      if (!models.available.some((entry) => entry.id === modelId)) throw new Error(`${options.launch.command} has no model ${modelId} (it has ${models.available.map((entry) => entry.name).join(', ')})`);
      if (models.current !== modelId) {
        const answer = await connection.setSessionConfigOption({ sessionId, configId: models.configId, value: modelId });
        models = modelsOf(answer.configOptions) ?? { ...models, current: modelId };
      }
      return models;
    },
    async setMode(modeId) {
      await connection.setSessionMode({ sessionId, modeId });
    },
    async cancel() {
      releasePending();
      await connection.cancel({ sessionId });
    },
    async close() {
      releasePending();
      await stop();
    },
    async kill() {
      releasePending();
      await kill();
    },
    exited,
  };
}

export interface AcpProbe {
  identity: AgentIdentity;
  signIn: AgentSignInMethod[];
  models?: AgentModels | undefined;
  noSession?: string | undefined;
}

export async function probeAcp(launch: AcpLaunch, cwd: string, start: AgentStart = {}): Promise<AcpProbe> {
  const child = startAgent(launch, cwd, start);
  const { stderr, exited, spawnFailed, stream, stop } = child;
  const endedEarly = exited.then(({ code, signal }) => {
    throw new AcpSessionError(`${launch.command} exited (${signal ?? code}) without answering as an ACP agent`, stderr.join('\n'));
  });
  const connection = new ClientSideConnection(() => ({
    async sessionUpdate() {},
    async requestPermission() { return { outcome: { outcome: 'cancelled' } }; },
  }), stream);
  try {
    const init = await Promise.race([
      connection.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false }, clientInfo: { name: 'koala-local-agent', version: '1.0.0' } }),
      spawnFailed,
      endedEarly,
    ]);
    const info = init.agentInfo;
    const name = info?.name ?? path.basename(launch.command);
    let noSession: string | undefined;
    const sessionEnded = exited.then(({ code, signal }) => {
      throw new AcpSessionError(`${launch.command} exited (${signal ?? code}) before opening a session`, stderr.join('\n'));
    });
    const outcome = <T>(work: Promise<T>) => work.then((value): { value: T } | { refused: string } => ({ value }), (err: unknown) => ({ refused: sessionErrorSaid(err, stderr) }));
    let linked: () => void = () => {};
    const waitsForPerson = new Promise<'waits'>((resolve) => { linked = () => resolve('waits'); });
    const signing = signIn(connection, launch, child, () => linked()).then(() => 'signed-in' as const);
    const signedIn = await outcome(Promise.race([signing, waitsForPerson, spawnFailed, sessionEnded]));
    void signing.catch(ignore('a sign-in that waits for a person ends with the probe, which reports it as not signed in'));
    if ('refused' in signedIn) noSession = signedIn.refused;
    else if (signedIn.value === 'waits') noSession = `${name} is not signed in on this machine yet; the first run shows the link to sign it in, to open on this machine`;
    const opened = noSession === undefined ? await outcome(Promise.race([connection.newSession({ cwd, mcpServers: [] }), spawnFailed, sessionEnded])) : undefined;
    if (opened && 'refused' in opened) noSession = opened.refused;
    if (noSession) console.warn(`[koala-local-agent] ${launch.command} answered as an ACP agent but opened no session, so its models are not known: ${noSession}`);
    void sessionEnded.catch(ignore('the session probe has settled, and the child is stopped next'));
    const models = modelsOf(opened && 'value' in opened ? opened.value.configOptions : undefined);
    return {
      ...(models ? { models } : {}),
      ...(noSession ? { noSession } : {}),
      identity: { name, ...(info?.title ? { title: info.title } : {}), ...(info?.version ? { version: info.version } : {}) },
      signIn: (init.authMethods ?? []).map((method) => ({ id: method.id, name: method.name })),
    };
  } catch (err) {
    if (err instanceof AcpSessionError) throw err;
    const ended = await Promise.race([exited, new Promise<undefined>((resolve) => setTimeout(resolve, EXIT_WAIT_MS, undefined))]);
    if (ended) throw new AcpSessionError(`${launch.command} exited (${ended.signal ?? ended.code}) without answering as an ACP agent`, stderr.join('\n'));
    throw new AcpSessionError(err instanceof RequestError ? requestErrorSaid(err) : (err as Error).message, stderr.join('\n'));
  } finally {
    void spawnFailed.catch(ignore('the probe has its answer or its failure already, and the child is stopped next'));
    void endedEarly.catch(ignore('the probe has its answer or its failure already, and the child is stopped next'));
    await stop();
  }
}
