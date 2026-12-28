import type { Server as SocketServer, Socket } from 'socket.io';
import type { UserMetadata } from '../lib/types.js';
import type { Principal } from '../lib/permissions.js';
import type { SocketSession } from '../lib/session-sockets.js';
import type { SessionSockets } from '../services/SessionSockets.js';
import type { Auth } from './auth.js';
import { refusedForNow, TRY_AGAIN } from '@koala/engine-core/socket-again';

export interface SocketSignInDeps {
  auth: Pick<Auth, 'sessionOf' | 'sessionHandle'>;
  sessionSockets: Pick<SessionSockets, 'track' | 'forget'>;
}

interface SignedInData {
  user?: UserMetadata | { id: string; email: string };
  principal?: Principal;
  session?: SocketSession;
}

export const SIGN_IN_UNCHECKED = TRY_AGAIN;

const signedInData = (socket: Socket): SignedInData => socket.data as SignedInData;

export const principalOfSocket = (socket: Pick<Socket, 'data'>): Principal | undefined => (socket.data as SignedInData).principal;

export const renewPrincipalOfSocket = (socket: Pick<Socket, 'data'>, principal: Principal): void => {
  signedInData(socket as Socket).principal = principal;
};

export interface SignedInSockets {
  stopTaking(): void;
}

export function signSocketsIn(io: SocketServer, deps: SocketSignInDeps): SignedInSockets {
  let stopping = false;
  if (deps.auth.sessionHandle) io.engine.use(deps.auth.sessionHandle);
  io.use((socket, next) => {
    if (stopping) {
      next(Object.assign(new Error('this backend is stopping; try again'), { data: SIGN_IN_UNCHECKED }));
      return;
    }
    const signIn = async (): Promise<Error | undefined> => {
      const signedIn = await deps.auth.sessionOf(socket.request);
      if (!signedIn) return new Error('Unauthorized');
      const data = signedInData(socket);
      data.user = signedIn.user;
      data.principal = signedIn.principal;
      data.session = { sessionId: signedIn.sessionId, personId: signedIn.user.id, sessionAt: signedIn.sessionAt };
      return undefined;
    };
    signIn().then((refused) => next(refused), (err: unknown) => {
      console.error(`[sockets] a connection's session could not be checked, so it is asked to try again: ${err instanceof Error ? err.message : String(err)}`);
      next(Object.assign(new Error('the session could not be checked; try again'), { data: SIGN_IN_UNCHECKED }));
    });
  });
  io.on('connection', (socket) => {
    const { session } = signedInData(socket);
    if (!session) return;
    deps.sessionSockets.track(socket, session);
    socket.on('disconnect', () => deps.sessionSockets.forget(socket.id));
  });
  return {
    stopTaking: () => {
      stopping = true;
      for (const namespace of io._nsps.values()) {
        if (namespace !== io.sockets) {
          const reject = (_socket: unknown, next: (err?: Error) => void) => next(refusedForNow('this backend is stopping; try again'));
          const fns = (namespace as unknown as { _fns?: Array<typeof reject> })._fns;
          if (Array.isArray(fns)) fns.unshift(reject);
          else namespace.use(reject);
        }
        namespace.disconnectSockets(true);
      }
    },
  };
}
