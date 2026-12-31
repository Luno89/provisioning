import type { Request, Response } from 'express';
import { cookieNamed, type AccessRevocations, type Auth, type KeptSession, type UserMetadata } from '../../platform/index.js';
import { confirmHere, proofFrom } from '../lib/second-factor.js';
import { browserIdOf, newBrowserSecret, REMEMBERED_SECONDS, rememberedUntil, stillRemembered } from '../lib/remembered-browsers.js';
import type { AuthService, Refusal, SignedInDevice } from '../services/AuthService.js';
import type { AccountsStore } from '../store.js';
import { signedFrom } from './signed-from.js';

export const DEVICE_COOKIE = 'device';

export interface Devices {
  known(req: Request): Promise<SignedInDevice>;
  remember(req: Request, res: Response, user: Pick<UserMetadata, 'id' | 'email'>): Promise<void>;
  kept(req: Request): Promise<KeptSession>;
  confirmed: (req: Request) => Promise<Refusal | undefined>;
}

export interface DevicesDeps {
  auth: Pick<Auth, 'getCookie' | 'sessionCookieOptions' | 'keptSession'>;
  store: Pick<AccountsStore, 'saveRememberedBrowser' | 'getRememberedBrowser' | 'forgetBrowsersOf'>;
  authService: Pick<AuthService, 'confirmProblem' | 'rootSignInProblem'>;
  place: { holdsAccounts: boolean };
  revocations?: Pick<AccessRevocations, 'listen'> | undefined;
  now?: (() => Date) | undefined;
}

const signedInUser = (req: Request): UserMetadata => {
  const user = (req as { user?: UserMetadata }).user;
  if (!user) throw new Error(`${req.method} ${req.path} asked for proof without a signed-in person`);
  return user;
};

async function takenConfirmation(req: Request): Promise<string | undefined> {
  const held = req.session?.confirmation;
  if (!held) return undefined;
  delete req.session.confirmation;
  await new Promise<void>((resolve, reject) => { req.session.save((err?: unknown) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve())); });
  return held.proof;
}

export function devicesFor(deps: DevicesDeps): Devices {
  const now = deps.now ?? (() => new Date());
  const deviceCookie = cookieNamed(DEVICE_COOKIE, deps.auth.sessionCookieOptions.secure);
  const held = async (req: Request) => {
    const secret = deps.auth.getCookie(req, deviceCookie);
    if (!secret) return undefined;
    const browser = await deps.store.getRememberedBrowser(browserIdOf(secret));
    return stillRemembered(browser, now()) ? { secret, browser } : undefined;
  };
  const known = async (req: Request): Promise<SignedInDevice> => {
    const found = await held(req);
    return found ? { account: found.browser.account, id: found.browser.id } : undefined;
  };
  deps.revocations?.listen((revoked) => deps.store.forgetBrowsersOf(revoked.personId, revoked.kept?.browser));
  return {
    known,
    remember: async (req, res, user) => {
      const account = user.email.trim().toLowerCase();
      const found = await held(req);
      const secret = found && found.browser.ownerId === user.id ? found.secret : newBrowserSecret();
      await deps.store.saveRememberedBrowser({ id: browserIdOf(secret), ownerId: user.id, account, expiresAt: rememberedUntil(now()) });
      res.cookie(deviceCookie, secret, { ...deps.auth.sessionCookieOptions, maxAge: REMEMBERED_SECONDS * 1000 });
    },
    kept: async (req) => ({ ...deps.auth.keptSession(req), browser: (await known(req))?.id }),
    confirmed: async (req) => {
      const user = signedInUser(req);
      if (confirmHere(user, deps.place) === 'root-sign-in') return deps.authService.rootSignInProblem(user, await takenConfirmation(req));
      return deps.authService.confirmProblem(user, proofFrom(req.body), await known(req), signedFrom(req));
    },
  };
}
