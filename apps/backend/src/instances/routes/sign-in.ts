import express, { Router, type Request, type Response } from 'express';
import { asyncRoute, authorize, principalFrom, signInRefusedPage, type BrowserSessions, type HeldConfirmation, type OpenRoute } from '../../platform/index.js';
import type { IdentityService } from '../services/IdentityService.js';
import type { RootSignIn } from '../services/RootSignIn.js';
import { EDGE_START_PATH } from '../lib/edge-auth.js';
import { START_PATH } from '../lib/oidc.js';

export interface InstanceSignIn {
  url: string;
}

const FRONT_PAGE = '/';

export const ROOT_CLIENT_OPEN: readonly OpenRoute[] = ['/oidc/start', '/oidc/callback'];

export const SIGN_IN_OPEN: readonly OpenRoute[] = ['/sign-in', ...ROOT_CLIENT_OPEN, '/oidc/backchannel-logout'];

export interface RootClientRouterDeps {
  signIn: Pick<RootSignIn, 'start' | 'callback'>;
  sessions: Pick<BrowserSessions, 'handle' | 'hold' | 'keep' | 'end' | 'of'>;
  publicUrl: string;
  confirmations?: { rootSignInProof(personId: string): Promise<HeldConfirmation> } | undefined;
  projectsOn?: string | undefined;
}

export function rootClientRouter(deps: RootClientRouterDeps): Router {
  const router = Router();

  router.get('/oidc/start', deps.sessions.handle, asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const confirming = req.query.confirm === '1';
    if (confirming && !deps.confirmations) return res.status(404).json({ error: 'This place confirms with your password or a code, not by signing in again' });
    if (confirming && !req.session.person) return res.status(401).json({ error: 'Sign in first; a fresh sign-in confirms only for the person signed in here' });
    const started = await deps.signIn.start(req.query.next, confirming);
    req.session.signingIn = started.started;
    res.redirect(302, started.url);
  }));

  router.get('/oidc/callback', deps.sessions.handle, asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const signedIn = await deps.signIn.callback(new URL(req.originalUrl, deps.publicUrl), req.session.signingIn, req.session.person);
    if (!signedIn.ok) {
      console.warn(`[sign-in] root's answer to a sign-in was refused (${signedIn.status}): ${signedIn.error}`);
      if (req.session.person) delete req.session.signingIn;
      else await deps.sessions.end(req);
      if (signedIn.notOnThisKoala && deps.projectsOn) return res.redirect(302, `${deps.projectsOn}?refused=1`);
      return res.status(signedIn.status).type('html').send(signInRefusedPage(signedIn.error, START_PATH));
    }
    if (signedIn.confirming) {
      if (!deps.confirmations) throw new Error('a sign-in again to confirm came back where none can start');
      delete req.session.signingIn;
      req.session.confirmation = await deps.confirmations.rootSignInProof(signedIn.person.sub);
      await deps.sessions.keep(req, signedIn.person);
      return res.redirect(302, `/#${signedIn.next ?? FRONT_PAGE}`);
    }
    await deps.sessions.hold(req, signedIn.person);
    if (signedIn.next?.startsWith(`${EDGE_START_PATH}?`)) return res.redirect(302, signedIn.next);
    if (signedIn.onlyApps && deps.projectsOn) return res.redirect(302, deps.projectsOn);
    return res.redirect(302, `/#${signedIn.next ?? FRONT_PAGE}`);
  }));

  router.get('/sessions', asyncRoute(async (req: Request, res: Response) => {
    const principal = principalFrom(req);
    const sessionId = (req as { sessionId?: string }).sessionId;
    if (!sessionId) return res.status(403).json({ error: 'Only a signed-in browser lists its sessions.' });
    const decision = authorize(principal, 'see-sessions', { kind: 'account', id: principal.id });
    if (!decision.allowed) return res.status(decision.status).json({ error: decision.error });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ sessions: await deps.sessions.of(principal.id, sessionId) });
  }));

  return router;
}

export function signInRouter(deps: RootClientRouterDeps & {
  signIn: Pick<RootSignIn, 'backchannel'>;
  identity: Pick<IdentityService, 'rootPageUrl'>;
}): Router {
  const router = Router();

  router.get('/sign-in', (_req: Request, res: Response) => {
    const answer: InstanceSignIn = { url: START_PATH };
    res.json(answer);
  });

  router.get('/account-removal', (_req: Request, res: Response) => {
    res.json({ url: deps.identity.rootPageUrl('remove-account') ?? null });
  });

  router.get('/account-page', (_req: Request, res: Response) => {
    res.json({ url: deps.identity.rootPageUrl('account') ?? null });
  });

  router.get('/projects-on', (_req: Request, res: Response) => {
    res.json({ url: deps.identity.rootPageUrl('projects-on') ?? null });
  });

  router.use(rootClientRouter({ ...deps, projectsOn: deps.identity.rootPageUrl('projects-on') }));

  router.post('/oidc/backchannel-logout', express.urlencoded({ extended: false, limit: '16kb' }), asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const outcome = await deps.signIn.backchannel(((req.body ?? {}) as { logout_token?: unknown }).logout_token);
    if (!outcome.ok) return res.status(400).json({ error: 'invalid_request', error_description: outcome.error });
    return res.status(200).end();
  }));

  return router;
}
