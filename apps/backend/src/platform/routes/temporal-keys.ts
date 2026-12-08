import { Router } from 'express';
import { temporalJwks } from '@koala/engine-core/temporal-auth';

export function temporalKeysRouter(deps: { temporalKey: string }): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(temporalJwks(deps.temporalKey));
  });
  return router;
}
