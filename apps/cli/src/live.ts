import { watch } from 'node:fs';
import path from 'node:path';
import { io as connected, type Socket } from 'socket.io-client';
import { failureOf, ignore } from '@koala/engine-core/failures';
import { connectsAgainByItself, handedToken } from '@koala/engine-core/link-again';
import type { Reopening } from '@koala/engine-core/reopening';
import { SESSION_TOKEN, SESSION_TOKEN_DUE } from '@koala/engine-core/socket-again';
import { cliConfigFile, type CliConfig } from './cli-config.js';
import type { ReachedKoala } from './koalas.js';
import { clientOf, savedSignIn, signedIn, type CliIo } from './signed-in.js';

export interface Live {
  on<Said>(event: string, heard: (said: Said) => void): void;
  opened(heard: () => void): void;
  readonly ended: Promise<void>;
  close(): void;
}

export interface LiveOver {
  again?: Reopening | undefined;
  connect?: ((url: string, options: { auth: ReturnType<typeof handedToken>['auth'] }) => Socket) | undefined;
}

export function liveOn(cli: CliIo, at: { config: CliConfig; koala: Pick<ReachedKoala, 'id'> & { address: string } }, over: LiveOver = {}): Live {
  const { config: { person }, koala } = at;
  const ending = Promise.withResolvers<void>();
  ending.promise.catch(ignore('whoever follows the connection hears why it ended'));

  const stillTheirs = (now: CliConfig): CliConfig => {
    if (now.person.id !== person.id) throw new Error(`this computer is now signed in as ${now.person.email}, not ${person.email}`);
    return now;
  };
  const freshToken = async (): Promise<string> => {
    const now = stillTheirs(await signedIn(cli));
    return clientOf(cli, now.rootUrl).koalaToken(now.accessToken, koala.id);
  };

  const handed = handedToken(freshToken, {}, () => undefined);
  const socket = (over.connect ?? ((url, options) => connected(url, { ...options, forceNew: true })))(koala.address, { auth: handed.auth });

  let done = false;
  const signIn = watch(cli.folder, (_what, file) => { if (file === path.basename(cliConfigFile(cli.folder))) signInChanged(); });
  const stop = (): boolean => {
    if (done) return false;
    done = true;
    signIn.close();
    socket.close();
    return true;
  };
  const endWith = (why: Error): void => { if (stop()) ending.reject(why); };
  const signInChanged = (): void => { savedSignIn(cli).then(stillTheirs).catch(endWith); };
  signIn.on('error', signInChanged);

  socket.on(SESSION_TOKEN_DUE, () => {
    freshToken().then((token) => { if (socket.connected) socket.emit(SESSION_TOKEN, { token }); }, (err: Error) => {
      const failure = failureOf(err);
      if (failure.kind === 'final') endWith(err);
      else cli.warn(`the live connection to ${koala.address} could not be renewed just now (${failure.reason}); it opens again once root answers`);
    });
  });
  connectsAgainByItself(socket, {
    who: 'koala',
    to: koala.address,
    say: (line) => { cli.warn(line); },
    stopped: () => done,
    again: over.again,
    tokenRefused: () => handed.refused,
    refusedForGood: (cause) => { endWith(cause === handed.refused ? cause as Error : new Error(`the Koala at ${koala.address} refused: ${(cause as Error).message}`)); },
  });

  return {
    on: (event, heard) => { socket.on(event, heard); },
    opened: (heard) => {
      socket.on('connect', heard);
      if (socket.connected) heard();
    },
    ended: ending.promise,
    close: () => { if (stop()) ending.resolve(); },
  };
}
