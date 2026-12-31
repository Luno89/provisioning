import { io, type Socket } from 'socket.io-client';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { failureOf } from '@koala/engine-core/failures';
import { connectsAgainByItself, handedToken } from '@koala/engine-core/link-again';
import { MACHINE_CLIENT_TOKEN } from '@koala/engine-core/machine-join';
import { realAfter, type After } from './device-worker-host.js';

export interface KoalaAccess {
  token(resource: string): Promise<string>;
  freshToken(resource: string): Promise<string>;
  renewsAt(resource: string): number | undefined;
}

export interface FollowedAccess extends KoalaAccess {
  onToken(resource: string, heard: (token: string) => void): () => void;
}

export function followedAccess(access: KoalaAccess): FollowedAccess {
  const last = new Map<string, string>();
  const listeners = new Map<string, Set<(token: string) => void>>();
  const seen = (resource: string) => (token: string): string => {
    if (last.get(resource) === token) return token;
    last.set(resource, token);
    for (const heard of listeners.get(resource) ?? []) heard(token);
    return token;
  };
  return {
    token: (resource) => access.token(resource).then(seen(resource)),
    freshToken: (resource) => access.freshToken(resource).then(seen(resource)),
    renewsAt: (resource) => access.renewsAt(resource),
    onToken: (resource, heard) => {
      const following = listeners.get(resource) ?? new Set();
      following.add(heard);
      listeners.set(resource, following);
      return () => { following.delete(heard); };
    },
  };
}

export interface TokenFreshness {
  access: FollowedAccess;
  resource: string;
  apply: (token: string) => Promise<void>;
  say: (line: string) => void;
  now?: (() => number) | undefined;
  after?: After | undefined;
}

export function keepTokenFresh(options: TokenFreshness): () => void {
  const { access, resource, say } = options;
  const now = options.now ?? Date.now;
  const after = options.after ?? realAfter;
  let cancel: () => void = () => undefined;
  let stopped = false;
  const again = reopening();
  let heard = 0;
  const renew = (): void => {
    const before = heard;
    access.freshToken(resource).then(() => {
      if (!stopped && heard === before) next();
    }, (err: Error) => {
      if (stopped) return;
      const failure = failureOf(err);
      if (failure.kind === 'final') {
        say(`this machine could not take a fresh token for its Koala from root (${err.message}); it hands its Koala's Temporal the next one it takes, and the one it holds ends meanwhile`);
        return;
      }
      say(`root could not give this machine a fresh token for its Koala just now (${failure.reason}); it asks again in ${again.seconds} s`);
      cancel = after(again.take(), renew);
    });
  };
  const next = (): void => {
    cancel();
    const at = access.renewsAt(resource);
    if (at === undefined) return say('this machine holds no token for its Koala to keep fresh; it takes one as it starts its work again');
    cancel = after(Math.max(0, at - now()), renew);
    return undefined;
  };
  const unfollow = access.onToken(resource, (token) => {
    if (stopped) return;
    heard += 1;
    options.apply(token).then(
      () => { again.reset(); if (!stopped) next(); },
      (err: Error) => say(`its Koala's Temporal could not be handed this machine's fresh token: ${err.message}`),
    );
  });
  next();
  return () => {
    stopped = true;
    unfollow();
    cancel();
  };
}

export interface KoalaSocketOptions {
  url: string;
  resource: string;
  access: KoalaAccess;
  auth: Record<string, unknown>;
  say: (line: string) => void;
  again?: Reopening | undefined;
}

export function koalaSocket(options: KoalaSocketOptions): Socket {
  const { access, resource, say } = options;
  const handed = handedToken(() => access.freshToken(resource), options.auth, (reason) => { say(`this machine could not take a token for its Koala from root (${reason})`); });
  const socket = io(`${options.url}/agent`, { auth: handed.auth, reconnection: true });
  let closed = false;
  const close = socket.close.bind(socket);
  socket.close = () => { closed = true; return close(); };
  connectsAgainByItself(socket, {
    who: 'this machine',
    to: 'its Koala',
    say,
    stopped: () => closed,
    again: options.again,
    tokenRefused: () => handed.refused,
    refusedForGood: (cause, reason) => say(cause === handed.refused
      ? `its Koala refused this machine, because root refused it a token for good (${reason}); it asks its Koala again only once root names its Koala again`
      : `its Koala refused this machine for good (${reason}); it asks its Koala again only once root names its Koala again`),
  });
  const emit = socket.emit.bind(socket);
  let sending = Promise.resolve();
  socket.emit = ((event: string, ...args: unknown[]) => {
    sending = sending.then(() => access.token(resource)).then((token) => {
      if (token !== handed.held && socket.connected) {
        handed.held = token;
        emit(MACHINE_CLIENT_TOKEN, { token });
      }
      emit(event, ...args);
    }, (err: Error) => {
      say(`its Koala was not sent ${event}: this machine could not take a token for it from root (${err.message}); it connects again, asking root again`);
      socket.disconnect().connect();
    });
    return socket;
  }) as typeof socket.emit;
  return socket;
}

export function connectAgainIfRefused(socket: Pick<Socket, 'active' | 'connect'>): boolean {
  if (socket.active) return false;
  socket.connect();
  return true;
}

export function whenRootNamesKoala(working: { url: string } | undefined, url: string): 'start' | 'again' | 'moved' {
  if (!working) return 'start';
  return working.url === url ? 'again' : 'moved';
}
