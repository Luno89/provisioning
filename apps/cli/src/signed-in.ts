import path from 'node:path';
import { CliClient } from '@koala/engine-core/cli-client';
import { failureOf, ignore, temporaryStatus } from '@koala/engine-core/failures';
import { configFromTokens, loadCliConfig, saveCliConfig, settingsFolderReady, type CliConfig } from './cli-config.js';

export interface CliIo {
  folder: string;
  rootUrl?: string | undefined;
  reach: typeof fetch;
  alone<T>(lock: string, work: () => Promise<T>, waitingFor: (pid: number) => void): Promise<T>;
  now(): number;
  say(line: string): void;
  warn(line: string): void;
  ask(question: string): Promise<string>;
  openBrowser(url: string): Promise<void>;
  stoppable<T>(work: (stopped: AbortSignal) => Promise<T>): Promise<T>;
}

const FRESH_FOR_MS = 60_000;

export const clientOf = (io: CliIo, rootUrl: string): CliClient => new CliClient({ rootUrl, reach: io.reach, now: () => io.now() });

export async function changingSignIn<T>(io: CliIo, work: () => Promise<T>): Promise<T> {
  await settingsFolderReady(io.folder);
  return io.alone(path.join(io.folder, 'cli.lock'), work, (pid) => io.warn(`waiting for the koala command that is changing your sign-in (process ${pid})`));
}

export async function savedSignIn(io: CliIo): Promise<CliConfig> {
  const saved = await loadCliConfig(io.folder);
  if (!saved) throw new Error('you are not signed in; run koala login');
  return saved;
}

export async function signedIn(io: CliIo): Promise<CliConfig> {
  const isFresh = (config: CliConfig): boolean => config.expiresAtMs - FRESH_FOR_MS > io.now();
  const saved = await savedSignIn(io);
  if (isFresh(saved)) return saved;
  return changingSignIn(io, async () => {
    const held = await savedSignIn(io);
    if (isFresh(held)) return held;
    const tokens = await clientOf(io, held.rootUrl).refresh(held.refreshToken);
    if (tokens.person.id !== held.person.id) throw new Error(`root answered for someone else than ${held.person.email}; run koala login again`);
    const renewed = configFromTokens(held.rootUrl, tokens, held.koalaId);
    await saveCliConfig(io.folder, renewed);
    return renewed;
  });
}

async function askedOf<T>(who: { name: string; at: string }, ask: () => Promise<Response>): Promise<T> {
  const answer = await ask().catch((err: unknown) => { throw new Error(`${who.name} at ${who.at} cannot be reached: ${failureOf(err).reason}`); });
  const body = await answer.json().catch(ignore('an answer that is not JSON is told below, by its status')) as unknown;
  if (answer.ok && body !== undefined) return body as T;
  const why = (body as { error?: unknown } | null | undefined)?.error;
  if (typeof why === 'string') throw new Error(`${who.name === 'root' ? 'root' : `${who.name} at ${who.at}`} refused: ${why}`);
  if (temporaryStatus(answer.status)) throw new Error(`${who.name} at ${who.at} cannot be reached: it answered ${answer.status}`);
  throw new Error(`${who.name} at ${who.at} answered ${answer.status} with nothing the CLI can read`);
}

export interface Sending {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
}

const bearing = (token: string, sending?: Sending): RequestInit => ({
  headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(sending?.body === undefined ? {} : { 'content-type': 'application/json' }) },
  redirect: 'error',
  ...(sending ? { method: sending.method } : {}),
  ...(sending?.body === undefined ? {} : { body: JSON.stringify(sending.body) }),
});

export const fromRoot = <T>(io: CliIo, config: CliConfig, route: string): Promise<T> =>
  askedOf({ name: 'root', at: config.rootUrl }, () => io.reach(`${config.rootUrl}/api${route}`, bearing(config.accessToken)));

export const fromKoala = <T>(io: CliIo, address: string, token: string, route: string, sending?: Sending): Promise<T> =>
  askedOf({ name: 'the Koala', at: address }, () => io.reach(`${address}/api${route}`, bearing(token, sending)));
