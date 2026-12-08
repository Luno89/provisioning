import { Router, type RequestHandler } from 'express';
import type { Readiness } from '../lib/readiness.js';

export function readinessRouter(deps: { readiness: () => Readiness; operatorOnly: RequestHandler }): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    const { ready } = deps.readiness();
    res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).json({ ready });
  });
  router.get('/detail', deps.operatorOnly, (_req, res) => {
    const readiness = deps.readiness();
    res.set('Cache-Control', 'no-store').status(readiness.ready ? 200 : 503).json(readiness);
  });
  return router;
}
