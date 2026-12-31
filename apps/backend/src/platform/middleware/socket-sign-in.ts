import type { Server as SocketServer, Socket } from 'socket.io';
import type { UserMetadata } from '../lib/types.js';
import type { Principal } from '../lib/permissions.js';
import { sameClaims } from '../lib/browser-session.js';
import { tokenEnd, type After, type SocketSession } from '../lib/session-sockets.js';
import type { SessionSockets } from '../services/SessionSockets.js';
import type { Auth, HeldSession } from './auth.js';
import { refusedForNow, SESSION_TOKEN, SESSION_TOKEN_DUE, TRY_AGAIN } from '@koala/engine-core/socket-again';

export interface SocketSignInDeps {
  auth: Pick<Auth, 'sessionOf' | 'sessionHandle'>;
  sessionSockets: Pick<SessionSockets, 'track' | 'forget' | 'renewed'>;
  now?: (() => number) | undefined;
  after?: After | undefined;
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

const tokenIn = (said: unknown): string | undefined => {
  const token = said && typeof said === 'object' && 'token' in said ? said.token : undefined;
  return typeof token === 'string' && token ? token : undefined;
};

const socketSession = ({ user, sessionId, sessionAt, until }: HeldSession): SocketSession =>
  ({ sessionId, personId: user.id, sessionAt, ...(until === undefined ? {} : { until }) });

const realAfter: After = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => { clearTimeout(timer); };
};

function endsWithItsToken(socket: Socket, first: SocketSession & { until: number }, deps: SocketSignInDeps): void {
  const close = (): void => { socket.disconnect(true); };
  const end = tokenEnd({ due: () => { socket.emit(SESSION_TOKEN_DUE); }, ended: close }, { now: deps.now ?? Date.now, after: deps.after ?? realAfter });
  const goesOnWith = async (token: string | undefined): Promise<void> => {
    const fresh = token ? await deps.auth.sessionOf(socket.request, token) : undefined;
    if (!socket.connected) return;
    if (!fresh || 'refused' in fresh || 'forbidden' in fresh || fresh.until === undefined || fresh.user.id !== first.personId) {
      close();
      return;
    }
    const data = signedInData(socket);
    const moved = !sameClaims(data.principal?.claims ?? [], fresh.principal.claims);
    data.principal = fresh.principal;
    data.session = socketSession(fresh);
    deps.sessionSockets.track(socket, data.session);
    if (moved) deps.sessionSockets.renewed(fresh.sessionId, fresh.principal);
    end.comes(fresh.until);
  };
  socket.on('disconnect', () => { end.cancel(); });
  socket.on(SESSION_TOKEN, (said: unknown) => {
    goesOnWith(tokenIn(said)).catch((err: unknown) => {
      console.error(`[sockets] a connection's fresh token could not be checked, so it keeps the time it had: ${err instanceof Error ? err.message : String(err)}`);
    });
  });
  end.comes(first.until);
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
      const signedIn = await deps.auth.sessionOf(socket.request, tokenIn(socket.handshake.auth));
      if (!signedIn) return new Error('Unauthorized');
      if ('refused' in signedIn) return new Error(`Unauthorized: ${signedIn.refused}`);
      if ('forbidden' in signedIn) return new Error(signedIn.forbidden);
      const data = signedInData(socket);
      data.user = signedIn.user;
      data.principal = signedIn.principal;
      data.session = socketSession(signedIn);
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
    if (session.until !== undefined) endsWithItsToken(socket, { ...session, until: session.until }, deps);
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
