import { Router, type Request, type Response } from 'express';
import { arrivedOverHttps, asyncRoute, type Auth, type BrowserSessions, type OpenRoute } from '../../platform/index.js';
import type { AppPage } from '../lib/app-session-page.js';
import { START_PATH } from '../lib/oidc.js';
import type { EdgeAuthService } from '../services/EdgeAuthService.js';

export const EDGE_AUTH_OPEN: readonly OpenRoute[] = ['/auth', '/start', '/callback', '/again'];

export interface EdgeAuthRouterDeps {
  edgeAuth: Pick<EdgeAuthService, 'checkForwardAuth' | 'startHandoff' | 'completeCallback' | 'signInAgain'>;
  auth: Pick<Auth, 'sessionOf'>;
  sessions: Pick<BrowserSessions, 'handle'>;
  signInStartPath?: string | undefined;
}

const headerOf = (req: Request, name: string): string | undefined => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

const hostReached = (req: Request): string | undefined => headerOf(req, 'x-forwarded-host') ?? headerOf(req, 'host');

const showing = (res: Response, page: AppPage): Response => res.set(page.headers).send(page.html);

export function edgeAuthRouter(deps: EdgeAuthRouterDeps): Router {
  const router = Router();
  const signInStart = deps.signInStartPath ?? START_PATH;

  router.all('/auth', asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const decision = await deps.edgeAuth.checkForwardAuth({
      host: hostReached(req),
      uri: headerOf(req, 'x-forwarded-uri'),
      proto: headerOf(req, 'x-forwarded-proto'),
      method: headerOf(req, 'x-forwarded-method') ?? req.method,
      accept: headerOf(req, 'accept'),
      secFetchMode: headerOf(req, 'sec-fetch-mode'),
      authorization: headerOf(req, 'authorization'),
      cookie: headerOf(req, 'cookie'),
      secure: req.secure === true,
    });
    if (decision.kind === 'allow') {
      for (const [name, value] of Object.entries(decision.headers)) res.setHeader(name, value);
      return res.status(200).end();
    }
    if (decision.kind === 'redirect') {
      return res.redirect(302, decision.location);
    }
    if (decision.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
    return res.status(decision.status).type('text/plain').send(decision.error);
  }));

  router.get('/start', deps.sessions.handle, asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const signedIn = await deps.auth.sessionOf(req);
    if (!signedIn) {
      return res.redirect(302, `${signInStart}?next=${encodeURIComponent(req.originalUrl)}`);
    }
    const outcome = await deps.edgeAuth.startHandoff(signedIn, req.query.host, req.query.path);
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    return res.redirect(302, outcome.redirectTo);
  }));

  router.get('/callback', asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const secure = arrivedOverHttps(headerOf(req, 'x-forwarded-proto'), req.secure === true);
    const outcome = await deps.edgeAuth.completeCallback(req.query.code, hostReached(req), secure);
    if (outcome.ok) res.setHeader('Set-Cookie', outcome.setCookie);
    if ('page' in outcome) return showing(res.status(outcome.ok ? 200 : outcome.status), outcome.page);
    return outcome.ok ? res.redirect(302, outcome.redirectTo) : res.status(outcome.status).json({ error: outcome.error });
  }));

  router.get('/again', asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const again = await deps.edgeAuth.signInAgain(hostReached(req), req.query.path);
    if (again.kind === 'page') return showing(res, again.page);
    if (again.kind === 'redirect') return res.redirect(302, again.location);
    return res.status(again.status).json({ error: again.error });
  }));

  return router;
}
