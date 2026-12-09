import { Router, type Request, type Response } from 'express';
import type { Readiness } from '../lib/readiness.js';
import type { MetricsService } from '../services/MetricsService.js';
import { asyncRoute } from '../middleware/async-route.js';

export type Asker = 'operator' | 'someone' | 'nobody';

export interface ReadinessRoutes {
  readiness: () => Readiness;
  askedBy: (req: Request) => Promise<Asker>;
  metrics: Pick<MetricsService, 'allowed'>;
}

export function readinessRouter(deps: ReadinessRoutes): Router {
  const router = Router();
  const said = (res: Response, readiness: Readiness | { ready: boolean }) =>
    res.set('Cache-Control', 'no-store').status(readiness.ready ? 200 : 503).json(readiness);
  router.get('/', (_req, res) => {
    said(res, { ready: deps.readiness().ready });
  });
  router.get('/detail', asyncRoute(async (req, res) => {
    if (deps.metrics.allowed(req.headers.authorization)) return said(res, deps.readiness());
    const asker = await deps.askedBy(req);
    if (asker === 'operator') return said(res, deps.readiness());
    return res.status(asker === 'someone' ? 403 : 401).json({ error: 'what root waits on is told to its operator, or to root itself with its METRICS_TOKEN' });
  }));
  return router;
}
