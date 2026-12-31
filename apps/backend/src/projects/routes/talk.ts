import { Router } from 'express';
import { asyncRoute, principalFrom } from '../../platform/index.js';
import type { TalkService } from '../services/TalkService.js';

export function talkRouter({ talk }: { talk: Pick<TalkService, 'talk'> }): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    res.json(await talk.talk(principalFrom(req)));
  }));

  return router;
}
