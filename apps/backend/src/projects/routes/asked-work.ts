import { Router } from 'express';
import { asyncRoute, fieldsOf, principalFrom } from '../../platform/index.js';
import type { AskedWorkService } from '../services/AskedWorkService.js';

export function askedWorkRouter({ asked, changed }: { asked: Pick<AskedWorkService, 'ask'>; changed: (ownerId: string) => void }): Router {
  const router = Router();

  router.post('/asked', asyncRoute(async (req, res) => {
    const { id } = principalFrom(req);
    const outcome = await asked.ask(id, fieldsOf(req.body));
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    changed(id);
    return res.status(201).json(outcome.tree);
  }));

  return router;
}
