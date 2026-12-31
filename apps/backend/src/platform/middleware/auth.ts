import express from 'express';
import { parseCookie as cookiesIn } from 'cookie';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { arrivedOverHttps, cookieNamed } from '../lib/auth.js';
import { BROWSER_SESSION_COOKIE, sessionsRevokedBy, type BrowserPerson, type PersonThroughRoot } from '../lib/browser-session.js';
import type { BrowserSessions } from '../services/BrowserSessions.js';
import type { AccessRevocations } from '../services/AccessRevocations.js';
import type { KeptSession } from '../lib/revocations.js';
import { inviteCodeHash, inviteExpired } from '../lib/invite-codes.js';
import { joinedBy, type PeopleChange } from '../lib/shared-invites.js';
import { setupCodeProblem } from '../lib/first-admin.js';
import type { Database } from '../lib/db-interface.js';
import type { InviteMetadata, UserMetadata } from '../lib/types.js';
import { signsInThroughRoot, type PlatformRole } from '../lib/platform-role.js';
import { asyncRoute } from './async-route.js';
import { authorize, principalOf, type Actions, type BearerSignIn, type LiveToken, type Principal, type RefusedToken, type Resource } from '../lib/permissions.js';

export interface ThroughRoot {
  sessions: BrowserSessions;
  signIn: Pick<PersonThroughRoot, 'due' | 'renew' | 'end'>;
}

export const parseCookie = (cookieHeader: string | undefined, name: string): string | undefined =>
  cookieHeader ? cookiesIn(cookieHeader)[name] : undefined;

export interface AuthDeps {
  db: Database;
  publicUrl: string;
  role: PlatformRole;
  instanceOwnerId?: string | undefined;
  setupCode?: string | undefined;
  throughRoot: ThroughRoot;
  bearer?: ((token: string, asked: Pick<express.Request, 'method' | 'path'>) => Promise<BearerSignIn>) | undefined;
  revocations?: Pick<AccessRevocations, 'listen'> | undefined;
  peopleChanged?: ((change: PeopleChange) => void) | undefined;
  open: readonly OpenMount[];
}

export const requireAllowed = <R extends Resource>(action: Actions[R['kind']], resource: R): express.RequestHandler => (req, res, next) => {
  const principal = (req as { principal?: Principal }).principal;
  const decision = principal ? authorize(principal, action, resource) : undefined;
  if (!decision?.allowed) return res.status(decision && !decision.allowed ? decision.status : 401).json({ error: decision && !decision.allowed ? decision.error : 'Sign in first' });
  next();
};

interface SignedIn {
  user: UserMetadata;
  principal: Principal;
  sessionId?: string | undefined;
}

const signedIn = (req: express.Request, fields: SignedIn): void => {
  Object.assign(req, fields);
};

export function principalFrom(req: express.Request): Principal {
  const principal = (req as { principal?: Principal }).principal;
  if (!principal) throw new Error(`${req.method} ${req.path} reached a route that needs a signed-in person without one`);
  return principal;
}

export const principalThroughRoot = (person: Pick<BrowserPerson, 'sub' | 'claims'>): Principal => ({ kind: 'person', id: person.sub, claims: person.claims });

export type Asker = 'operator' | 'someone' | 'nobody';

export interface HeldSession {
  user: UserMetadata;
  principal: Principal;
  sessionId: string;
  sessionAt: number;
  until?: number | undefined;
}

export interface SessionOf {
  (req: IncomingMessage, token: string | undefined): Promise<HeldSession | RefusedToken | undefined>;
  (req: IncomingMessage): Promise<HeldSession | undefined>;
}

interface Answered {
  user: UserMetadata;
  principal: Principal;
  browser?: { id: string; at: number } | undefined;
  live?: LiveToken | undefined;
}

export interface Auth {
  getCookie: (req: express.Request, name: string) => string | undefined;
  userOf: (req: express.Request) => Promise<UserMetadata | undefined>;
  sessionOf: SessionOf;
  sessionHandle: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void;
  securedFor: (arrived: { headers: IncomingHttpHeaders; secure: boolean }) => boolean;
  requireAuth: express.RequestHandler;
  requireOperator: (action: Actions['install']) => express.RequestHandler;
  askerOf: (req: express.Request, action: Actions['install']) => Promise<Asker>;
  principalFor: (user: Pick<UserMetadata, 'id' | 'roles'>) => Principal;
  keptSession: (req: express.Request) => KeptSession;
  clearSession: (res: express.Response) => void;
  endSession: (req: express.Request) => Promise<string | undefined>;
  sessionCookieOptions: { httpOnly: boolean; secure: boolean; sameSite: 'lax' };
  checkAndConsumeInvite: (
    code: string | undefined,
    newUserId: string,
    isFirstUser: boolean,
    email?: string,
  ) => Promise<string | null>;
  inviteProblem: (code: string | undefined, isFirstUser: boolean, email: string) => Promise<string | null>;
  claimHeldInvite: (codeHash: string, newUserId: string, email: string) => Promise<string | null>;
}

export type OpenRoute = string | RegExp;

export interface OpenMount {
  mount: `/${string}`;
  routes: readonly OpenRoute[];
}

function openedBy(open: readonly OpenMount[]): (req: express.Request, res: express.Response) => Promise<boolean> {
  const opened = express.Router();
  const marked = new WeakSet<express.Request>();
  const mark: express.RequestHandler = (req, _res, next) => {
    marked.add(req);
    next('router');
  };
  for (const { mount, routes } of open) {
    const under = express.Router();
    for (const route of routes) under.all(route, mark);
    opened.use(mount, under);
  }
  return (req, res) => new Promise((resolve, reject) => {
    opened(req, res, (err?: unknown) => {
      if (err && err !== 'router') reject(err instanceof Error ? err : new Error(String(err)));
      else resolve(marked.has(req));
    });
  });
}

const userOfPerson = (person: BrowserPerson): UserMetadata => ({
  id: person.sub,
  email: person.email,
  emailVerified: true,
  twoFactorEnabled: false,
  createdAt: new Date(person.sessionAt).toISOString(),
});

type HeldRequest = IncomingMessage & Pick<express.Request, 'session' | 'sessionID'>;

const ran = (handle: Auth['sessionHandle'], req: IncomingMessage, res: ServerResponse): Promise<void> =>
  new Promise((resolve, reject) => { handle(req, res, (err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve())); });

export function createAuth({ db, publicUrl, role, instanceOwnerId, setupCode, throughRoot, bearer, revocations, peopleChanged, open }: AuthDeps): Auth {
  if (role === 'root' && !peopleChanged) throw new Error('root makes accounts with project invites, so it is told whom to tell when one joins a project');
  if (signsInThroughRoot(role) && revocations) throw new Error(`a ${role} hears revocations from root's back-channel, so it is given none to listen to`);
  if (!signsInThroughRoot(role) && !revocations) throw new Error(`a ${role} ends its own browser sessions when a person's access is revoked, so it is given the revocations to listen to`);
  const { sessions } = throughRoot;
  revocations?.listen(async (revoked) => sessions.endOf(sessionsRevokedBy(revoked)));
  const opens = openedBy(open);
  const principalFor = (user: Pick<UserMetadata, 'id' | 'roles'>): Principal => principalOf(user, { role, instanceOwnerId });
  const getCookie = (req: express.Request, name: string) => parseCookie(req.headers.cookie, name);

  const sessionCookieOptions = {
    httpOnly: true,
    secure: publicUrl.startsWith('https://'),
    sameSite: 'lax' as const,
  };
  const securedFor = (arrived: { headers: IncomingHttpHeaders; secure: boolean }): boolean =>
    signsInThroughRoot(role) ? arrivedOverHttps(arrived.headers['x-forwarded-proto'], arrived.secure) : sessionCookieOptions.secure;

  const personHeld = async (req: HeldRequest): Promise<BrowserPerson | undefined> => {
    const held = req.session?.person;
    if (!held) return undefined;
    const fresh = await sessions.fresh(req.sessionID, held, throughRoot.signIn);
    if (fresh === 'ended') {
      await sessions.end(req as express.Request);
      return undefined;
    }
    if (fresh === 'kept') return held;
    if (fresh !== held) await sessions.keep(req as express.Request, fresh);
    return fresh;
  };

  const accountOf = async (person: BrowserPerson): Promise<UserMetadata | undefined> => {
    if (signsInThroughRoot(role)) return userOfPerson(person);
    const user = await db.accounts.getUserById(person.sub);
    return !user || user.removal ? undefined : user;
  };

  const principalOfPerson = (person: BrowserPerson, user: UserMetadata): Principal =>
    signsInThroughRoot(role) ? principalThroughRoot(person) : principalFor(user);

  async function signedInBy(req: HeldRequest): Promise<{ person: BrowserPerson; user: UserMetadata } | undefined> {
    const person = await personHeld(req);
    const user = person ? await accountOf(person) : undefined;
    return person && user ? { person, user } : undefined;
  }

  async function askedBy(req: IncomingMessage, token: string | undefined): Promise<Answered | RefusedToken | undefined> {
    if (bearer && token) return bearer(token, { method: req.method ?? '', path: (req as Partial<express.Request>).path ?? req.url ?? '' });
    const held = await signedInBy(req as HeldRequest);
    return held && { user: held.user, principal: principalOfPerson(held.person, held.user), browser: { id: (req as HeldRequest).sessionID, at: held.person.sessionAt } };
  }

  function sessionOf(req: IncomingMessage, token: string | undefined): Promise<HeldSession | RefusedToken | undefined>;
  function sessionOf(req: IncomingMessage): Promise<HeldSession | undefined>;
  async function sessionOf(req: IncomingMessage, token?: string): Promise<HeldSession | RefusedToken | undefined> {
    const asked = await askedBy(req, token);
    if (!asked || 'refused' in asked || 'forbidden' in asked) return asked;
    const { user, principal, browser, live } = asked;
    if (browser) return { user, principal, sessionId: browser.id, sessionAt: browser.at };
    return live ? { user, principal, sessionId: live.id, sessionAt: live.at, until: live.until } : { refused: 'this token opens no live connection' };
  }

  async function userOf(req: express.Request): Promise<UserMetadata | undefined> {
    await ran(sessions.handle, req, req.res!);
    return (await sessionOf(req))?.user;
  }

  const keptSession = (req: express.Request): KeptSession => {
    const rootSid = req.session?.person?.rootSid;
    if (!rootSid) throw new Error(`${req.method} ${req.path} kept a browser signed in that root named no session for`);
    return { session: req.sessionID, rootSid };
  };

  async function endSession(req: express.Request): Promise<string | undefined> {
    await ran(sessions.handle, req, req.res!);
    const person = req.session?.person;
    if (!person) return undefined;
    await sessions.end(req);
    return throughRoot.signIn.end(person);
  }

  const requireAuth: express.RequestHandler = asyncRoute(async (req, res, next) => {
    if (await opens(req, res)) return next();
    await ran(sessions.handle, req, res);
    const presented = bearer ? /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] : undefined;
    if (!presented && !req.session?.person) return res.status(401).json({ error: 'Unauthorized: Session missing' });
    const asked = await askedBy(req, presented);
    if (!asked) return res.status(401).json({ error: 'Unauthorized: Session invalid or expired' });
    if ('refused' in asked) return res.status(401).json({ error: `Unauthorized: ${asked.refused}` });
    if ('forbidden' in asked) return res.status(403).json({ error: asked.forbidden });
    signedIn(req, { user: asked.user, principal: asked.principal, ...(asked.browser ? { sessionId: asked.browser.id } : {}) });
    next();
  });

  const operates = (principal: Principal, action: Actions['install']) => authorize(principal, action, { kind: 'install' });

  const requireOperator = (action: Actions['install']): express.RequestHandler => (req, res, next) => {
    const principal = (req as { principal?: Principal }).principal;
    const decision = principal ? operates(principal, action) : undefined;
    if (!decision?.allowed) return res.status(403).json({ error: decision && !decision.allowed ? decision.error : 'Sign in first' });
    next();
  };

  async function askerOf(req: express.Request, action: Actions['install']): Promise<Asker> {
    await ran(sessions.handle, req, req.res!);
    const held = await signedInBy(req as HeldRequest);
    if (!held) return 'nobody';
    return operates(principalOfPerson(held.person, held.user), action).allowed ? 'operator' : 'someone';
  }

  const clearSession = (res: express.Response) => {
    res.clearCookie(cookieNamed(BROWSER_SESSION_COOKIE, true), { ...sessionCookieOptions, secure: true, path: '/' });
    res.clearCookie(cookieNamed(BROWSER_SESSION_COOKIE, false), { ...sessionCookieOptions, secure: false, path: '/' });
  };

  const inviteRefusal = (invite: InviteMetadata | undefined, email: string | undefined): string | null => {
    if (!invite) return 'Invalid invite code';
    if (invite.usedBy) return 'This invite code has already been used';
    if (invite.withdrawnAt) return 'This invite was withdrawn; ask whoever sent it for a new one';
    if (inviteExpired(invite, new Date())) return 'This invite has expired; ask whoever sent it for a new one';
    if (invite.email && (!email || invite.email.trim().toLowerCase() !== email.trim().toLowerCase())) return `This invite is for ${invite.email}; sign up with that address`;
    return null;
  };

  async function inviteProblem(code: string | undefined, isFirstUser: boolean, email: string): Promise<string | null> {
    if (isFirstUser) return setupCodeProblem(setupCode, code) ?? null;
    if (!code) return 'An invite code is required to create an account';
    return inviteRefusal(await db.accounts.getInviteByCode(code), email);
  }

  async function claimHeldInvite(codeHash: string, newUserId: string, email: string): Promise<string | null> {
    const invite = await db.accounts.getInviteByHash(codeHash);
    const refused = inviteRefusal(invite, email);
    if (refused) return refused;
    if (!(await db.accounts.claimInviteByHash(codeHash, newUserId, new Date().toISOString()))) return 'This invite code has already been used';
    const joined = joinedBy(invite!, newUserId);
    if (joined) peopleChanged?.(joined);
    return null;
  }

  async function checkAndConsumeInvite(code: string | undefined, newUserId: string, isFirstUser: boolean, email?: string): Promise<string | null> {
    if (isFirstUser) {
      const refused = setupCodeProblem(setupCode, code);
      if (refused) return refused;
      return await db.accounts.claimFirstAdmin(newUserId, new Date().toISOString()) ? null : 'Someone has just become the first account here; ask them for an invite';
    }
    if (!code) return 'An invite code is required to create an account';
    return claimHeldInvite(inviteCodeHash(code), newUserId, email ?? '');
  }

  return {
    getCookie, userOf, sessionOf, sessionHandle: sessions.handle, securedFor, requireAuth, requireOperator, askerOf, principalFor,
    keptSession, clearSession, endSession, sessionCookieOptions, checkAndConsumeInvite, inviteProblem, claimHeldInvite,
  };
}
