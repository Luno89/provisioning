import { Router, type Request, type Response } from 'express';
import { asyncRoute, type OpenRoute } from '../../platform/index.js';
import type { IdentityService } from '../services/IdentityService.js';
import type { Reach } from '../lib/instance-watch.js';
import { signInWaitingFor } from '../lib/oidc.js';

const userOf = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;

export const IDENTITY_OPEN: readonly OpenRoute[] = ['/keys', '/go'];

export function identityRouter(deps: {
  servesTenants: boolean;
  accounts?: {
    identity: Pick<IdentityService, 'publicKeys' | 'instanceOf' | 'goUrl'>;
    signedIn: (req: Request) => Promise<{ id: string; email: string } | undefined>;
    reachOf?: ((instanceId: string) => Promise<Reach | undefined>) | undefined;
  } | undefined;
}): Router {
  const router = Router();
  const { accounts } = deps;

  router.get('/instance', asyncRoute(async (req: Request, res: Response) => {
    const found = accounts ? await accounts.identity.instanceOf(userOf(req).id) : undefined;
    const reach = found && accounts?.reachOf ? await accounts.reachOf(found.id) : undefined;
    const waiting = found ? signInWaitingFor(found) : undefined;
    const instance = found ? { id: found.id, url: found.url, ...(reach && !reach.reachable && reach.unreachableSince ? { unreachableSince: reach.unreachableSince } : {}), ...(waiting ? { signInWaiting: waiting } : {}) } : null;
    res.json({ instance, servesTenants: deps.servesTenants });
  }));
  if (!accounts) return router;

  router.get('/keys', (_req: Request, res: Response) => {
    res.json({ keys: accounts.identity.publicKeys() });
  });

  router.get('/go', asyncRoute(async (req: Request, res: Response) => {
    const user = await accounts.signedIn(req);
    res.setHeader('Cache-Control', 'no-store');
    if (!user) return res.redirect(302, '/');
    const project = typeof req.query.project === 'string' && req.query.project ? req.query.project : undefined;
    const going = project ? await accounts.identity.goUrl(user, project) : await accounts.identity.goUrl(user);
    if (!going) return res.status(404).json({ error: project ? 'you are not on that project' : 'you have no instance yet' });
    if ('waiting' in going) return res.status(409).json({ error: going.waiting });
    return res.redirect(302, going.url);
  }));

  return router;
}
