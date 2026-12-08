import { Router } from 'express';
import type { Readiness } from '../lib/readiness.js';

export function readinessRouter(deps: { readiness: () => Readiness }): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    const readiness = deps.readiness();
    res.set('Cache-Control', 'no-store').status(readiness.ready ? 200 : 503).json(readiness);
  });
  return router;
}
