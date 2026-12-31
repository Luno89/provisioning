import { Router, type Request, type Response } from 'express';
import { asyncRoute, authorize, principalFrom, removalProgressOf, removalProgressToken, type OpenRoute, type SecretKey } from '../../platform/index.js';
import type { CliSignIns, SecurityEvents } from '../services/SecurityEvents.js';
import type { AccountRemovalService } from '../services/AccountRemovalService.js';
import type { Refusal } from '../services/AuthService.js';

const userOf = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;

export interface AccountRouterDeps {
  removal: Pick<AccountRemovalService, 'preview' | 'remove' | 'removalProgress'>;
  clearSession: (res: Response) => void;
  confirmed: (req: Request) => Promise<Refusal | undefined>;
  progressKey: SecretKey;
  security: Pick<SecurityEvents, 'mine' | 'cliSignInOf'>;
  cliSignIns: CliSignIns;
}

export const ACCOUNT_OPEN: readonly OpenRoute[] = ['/removal/progress'];

export function accountRouter(deps: AccountRouterDeps): Router {
  const router = Router();

  router.get('/removal/progress', asyncRoute(async (req: Request, res: Response) => {
    const presented = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const ownerId = presented ? removalProgressOf(presented, deps.progressKey) : undefined;
    if (!ownerId) return res.status(401).json({ error: 'This does not show a removal' });
    const progress = await deps.removal.removalProgress(ownerId);
    if (!progress) return res.status(404).json({ error: 'This account is not being removed' });
    return res.json('removal' in progress ? { ...progress, progress: removalProgressToken(ownerId, deps.progressKey) } : progress);
  }));

  router.get('/security', asyncRoute(async (req: Request, res: Response) => {
    const principal = principalFrom(req);
    const decision = authorize(principal, 'see-security-events', { kind: 'account', id: principal.id });
    if (!decision.allowed) return res.status(decision.status).json({ error: decision.error });
    const { before } = req.query;
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await deps.security.mine(principal.id, await deps.cliSignIns.cliSignInsOf(principal.id), typeof before === 'string' ? before : undefined));
  }));

  router.post('/security/:id/end-sign-in', asyncRoute(async (req: Request<{ id: string }>, res: Response) => {
    const principal = principalFrom(req);
    const decision = authorize(principal, 'see-security-events', { kind: 'account', id: principal.id });
    if (!decision.allowed) return res.status(decision.status).json({ error: decision.error });
    const signIn = await deps.security.cliSignInOf(principal.id, req.params.id);
    if (!signIn) return res.status(404).json({ error: 'That is not a sign-in of the CLI on your account' });
    await deps.cliSignIns.endCliSignIn(principal.id, signIn);
    return res.json({ ended: true });
  }));

  router.get('/removal', asyncRoute(async (req: Request, res: Response) => {
    const preview = await deps.removal.preview(userOf(req).id);
    if (!preview) return res.status(404).json({ error: 'There is no such account' });
    return res.json(preview);
  }));

  router.delete('/', asyncRoute(async (req: Request, res: Response) => {
    const { confirm: given } = (req.body ?? {}) as { confirm?: unknown };
    const confirm = typeof given === 'string' ? given : '';
    const outcome = await deps.removal.remove({ ownerId: userOf(req).id, requestedBy: userOf(req).id, confirm }, principalFrom(req), () => deps.confirmed(req));
    if (!outcome.ok) return res.status(outcome.refusal.status).json(outcome.refusal);
    deps.clearSession(res);
    return res.status(202).json({ state: outcome.state, progress: removalProgressToken(userOf(req).id, deps.progressKey) });
  }));

  return router;
}
