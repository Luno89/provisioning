import { io, type Socket } from 'socket.io-client';
import { PLACE_KOALA, STOP_KOALA } from '@koala/engine-core/koala-install';
import { MACHINE_CLIENT_TOKEN, MACHINE_KEY_REPLACE } from '@koala/engine-core/machine-join';
import { clientRefused, keyReplacementFrom, type KeyReplacement } from '@koala/engine-core/root-client';
import type { Reopening } from '@koala/engine-core/reopening';
import { connectsAgainByItself } from './link-again.js';

export interface Koala {
  url: string;
  resource: string;
}

export interface RootLinkOptions {
  rootUrl: string;
  client: { token(): Promise<string>; freshToken(): Promise<string> };
  meshIp: () => Promise<string | undefined>;
  onKoala: (koala: Koala) => void;
  onRemoved: () => Promise<void> | void;
  onRemovedEnd?: (() => void) | undefined;
  onNotKnown: () => void;
  removeCommand: string;
  onPlaceKoala?: ((raw: unknown) => boolean) | undefined;
  onStopKoala?: ((raw: unknown) => void) | undefined;
  onReplaceKey?: ((offer: KeyReplacement) => Promise<void>) | undefined;
  say: (line: string) => void;
  connect?: ((url: string, options: Parameters<typeof io>[1]) => Socket) | undefined;
  again?: Reopening | undefined;
}

export interface RootLink {
  socket: Socket;
  askKoala(): void;
  close(): void;
}

export const koalaFrom = (raw: unknown): Koala | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const { url, resource } = raw as { url?: unknown; resource?: unknown };
  return typeof url === 'string' && url && typeof resource === 'string' && resource ? { url, resource } : undefined;
};

export function linkToRoot(options: RootLinkOptions): RootLink {
  const { say } = options;
  let held: string | undefined;
  let tokenRefused: unknown;
  const auth = (answer: (data: { token?: string }) => void): void => {
    options.client.freshToken().then((token) => {
      tokenRefused = undefined;
      held = token;
      answer({ token });
    }, (err: Error) => {
      tokenRefused = err;
      say(`this machine could not take a token from root (${err.message})`);
      answer({});
    });
  };
  const socket = (options.connect ?? io)(`${options.rootUrl}/machine-account`, { auth, reconnection: true });
  const send = (event: string, ...args: unknown[]): void => {
    options.client.token().then((token) => {
      if (!socket.connected) return;
      if (token !== held) {
        held = token;
        socket.emit(MACHINE_CLIENT_TOKEN, { token });
      }
      socket.emit(event, ...args);
    }, (err: Error) => say(`root was not told ${event}: this machine could not take a token from root (${err.message})`));
  };
  const askKoala = () => { if (socket.connected) send('machine:koala?'); };

  socket.on('connect', () => {
    say(`connected to root at ${options.rootUrl}`);
    void options.meshIp().then((ip) => { if (ip) send('machine:mesh', { ip }); });
  });
  let removal: Promise<{ uninstalled: true } | { uninstalled: false; problem: string }> | undefined;
  socket.on('machine:removed', (ack?: (answer: { uninstalled: boolean; problem?: string }) => void) => {
    socket.io.opts.reconnection = false;
    removal ??= Promise.resolve().then(() => options.onRemoved()).then(
      () => ({ uninstalled: true as const }),
      (err: Error) => ({ uninstalled: false as const, problem: err.message }),
    );
    void removal.then((answer) => {
      if (typeof ack !== 'function' || !socket.connected) return endRemoval();
      socket.once('disconnect', endRemoval);
      ack(answer);
      return undefined;
    });
  });
  let removalEnded = false;
  const endRemoval = () => {
    if (removalEnded) return;
    removalEnded = true;
    options.onRemovedEnd?.();
  };
  socket.on(PLACE_KOALA, (raw: unknown, ack?: (answer: { taken: boolean }) => void) => {
    const taken = options.onPlaceKoala?.(raw) ?? false;
    if (typeof ack === 'function') ack({ taken });
  });
  socket.on(STOP_KOALA, (raw: unknown) => { options.onStopKoala?.(raw); });
  socket.on(MACHINE_KEY_REPLACE, (raw: unknown, ack?: (answer: { replaced: boolean; problem?: string }) => void) => {
    const offer = keyReplacementFrom(raw);
    const replacing = !offer
      ? Promise.reject(new Error('root\'s offer named no one-use token or no address to send the new key to'))
      : options.onReplaceKey ? options.onReplaceKey(offer) : Promise.reject(new Error('this agent cannot replace its key'));
    void replacing.then(
      () => {
        say('this machine replaced its key at root');
        if (typeof ack === 'function') ack({ replaced: true });
      },
      (err: Error) => {
        say(`this machine could not replace its key at root: ${err.message}`);
        if (typeof ack === 'function') ack({ replaced: false, problem: err.message });
      },
    );
  });
  socket.on('machine:koala', (raw: unknown) => {
    const koala = koalaFrom(raw);
    if (!koala) {
      say('root names no Koala for this machine yet; it waits until there is one');
      return;
    }
    options.onKoala(koala);
  });
  let closed = false;
  let notKnown = false;
  socket.on('disconnect', (reason) => say(`root disconnected: ${reason}`));
  socket.on('connect_error', (err: Error) => say(`root refused or could not be reached: ${err.message}`));
  connectsAgainByItself(socket, {
    to: 'root',
    say,
    stopped: () => Boolean(removal) || notKnown || closed,
    again: options.again,
    tokenRefused: () => tokenRefused,
    refusedForGood: (cause, reason) => {
      if (!clientRefused(cause)) {
        say(`root refused this machine for good (${reason}); it connects to root again only when the agent starts again`);
        return;
      }
      notKnown = true;
      socket.io.opts.reconnection = false;
      say(`root no longer knows this machine (${reason}): it was removed at root, or its key was revoked, while the agent could not hear it. It connects to root again no more and stops its own service; it uninstalls nothing. To uninstall what the join put here, run: ${options.removeCommand}`);
      options.onNotKnown();
    },
  });
  return {
    socket,
    askKoala,
    close: () => { closed = true; socket.close(); },
  };
}
