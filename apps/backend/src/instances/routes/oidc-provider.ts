import { Router, urlencoded, type Request, type Response } from 'express';
import { asyncRoute, formActionAlso, signInRefusedPage, type Auth } from '../../platform/index.js';
import { asIssuerRequest, LOGOUT_SCRIPT_FILE, resumeAt } from '../lib/oidc.js';
import type { RootProvider } from '../services/RootProvider.js';
import { LOGOUT_SCRIPT } from '../services/served-scripts.js';

export function oidcProviderRouter(deps: {
  provider: Pick<RootProvider, 'provider' | 'continueInteraction' | 'programAsking' | 'answerProgram' |'issuer' | 'proxied'>;
  auth: Pick<Auth, 'sessionHandle' | 'sessionOf' | 'endSession' | 'clearSession'>;
  interactions: Router;
}): Router {
  const router = Router();

  router.use((req, _res, next) => {
    Object.assign(req.headers, asIssuerRequest(deps.provider.issuer, req.headers, deps.provider.proxied, req.socket.remoteAddress));
    next();
  });

  router.post('/session/end/confirm', asyncRoute(async (req: Request, res: Response, next) => {
    await deps.auth.endSession(req);
    deps.auth.clearSession(res);
    next();
  }));

  router.get(LOGOUT_SCRIPT_FILE, (_req, res) => {
    res.type('application/javascript').send(LOGOUT_SCRIPT);
  });

  router.get('/interaction/:uid', asyncRoute(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    await new Promise<void>((resolve, reject) => { deps.auth.sessionHandle(req, res, (err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve())); });
    const program = await deps.provider.programAsking(req, res);
    if (program) {
      for (const header of ['Content-Security-Policy', 'Content-Security-Policy-Report-Only']) {
        const policy = res.getHeader(header);
        if (typeof policy === 'string') res.setHeader(header, formActionAlso(policy, [program.returns]));
      }
      return res.type('html').send(program.page);
    }
    const held = await deps.auth.sessionOf(req);
    const waiting = await deps.provider.continueInteraction(req, res, held ? { accountId: held.user.id, sessionAt: held.sessionAt } : undefined);
    if (waiting) res.redirect(302, resumeAt(waiting.resume, waiting.again));
  }));

  router.post('/interaction/:uid/approval', urlencoded({ extended: false }), asyncRoute(async (req: Request, res: Response) => {
    const answer = ((req.body ?? {}) as { answer?: unknown }).answer;
    if (answer !== 'allow' && answer !== 'refuse') return res.status(400).type('html').send(signInRefusedPage('go back and choose whether to sign it in or refuse it', '/'));
    if (await deps.provider.answerProgram(req, res, answer === 'allow') === 'gone') return res.status(410).type('html').send(signInRefusedPage('this sign-in has ended; run koala login in your terminal again', '/'));
  }));

  router.use('/interaction/:uid', deps.interactions);

  router.use(deps.provider.provider.callback());
  return router;
}
