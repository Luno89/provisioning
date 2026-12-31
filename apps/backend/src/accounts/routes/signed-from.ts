import type { Request, Response } from 'express';
import { cookieNamed, deviceLabel, type Auth } from '../../platform/index.js';
import { browserIdOf, newBrowserSecret, REMEMBERED_SECONDS } from '../lib/remembered-browsers.js';
import type { SignedFrom, SignedInCli, SignedInKoala } from '../lib/security-events.js';
import type { SecurityRecorder } from '../services/SecurityEvents.js';
import type { AccountsStore } from '../store.js';

export const BROWSER_COOKIE = 'browser';

const MADE_HERE = /^[\w-]{43}$/;

export function signedFrom(req: Pick<Request, 'ip' | 'headers'>): SignedFrom {
  const agent = req.headers['user-agent'];
  return { ...(req.ip ? { address: req.ip } : {}), ...(agent ? { device: deviceLabel(agent) } : {}) };
}

export interface SignInsSeen {
  signedIn(req: Request, res: Response, who: { accountId: string; koala?: SignedInKoala | undefined; cli?: SignedInCli | undefined }): Promise<void>;
  changed(accountId: string): void;
}

export function signInsSeenFor(deps: {
  auth: Pick<Auth, 'getCookie' | 'sessionCookieOptions'>;
  store: Pick<AccountsStore, 'browserSeen' | 'rememberSeenBrowser'>;
  security: SecurityRecorder;
  now?: (() => Date) | undefined;
  changed: SignInsSeen['changed'];
}): SignInsSeen {
  const now = deps.now ?? (() => new Date());
  const cookie = cookieNamed(BROWSER_COOKIE, deps.auth.sessionCookieOptions.secure);
  return {
    changed: deps.changed,
    signedIn: async (req, res, { accountId, koala, cli }) => {
      const held = deps.auth.getCookie(req, cookie);
      const secret = held && MADE_HERE.test(held) ? held : newBrowserSecret();
      const browser = browserIdOf(secret);
      const seen = await deps.store.browserSeen(accountId, browser);
      await deps.security.record({ ownerId: accountId, kind: 'signed-in', ...signedFrom(req), ...(koala ? { koala } : {}), ...(cli ? { cli } : {}), ...(seen === 'new' ? { newBrowser: true } : {}) });
      deps.changed(accountId);
      await deps.store.rememberSeenBrowser(accountId, browser, now().toISOString());
      res.cookie(cookie, secret, { ...deps.auth.sessionCookieOptions, maxAge: REMEMBERED_SECONDS * 1000 });
    },
  };
}
