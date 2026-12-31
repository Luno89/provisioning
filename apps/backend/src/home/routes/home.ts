import { Router } from 'express';
import { asyncRoute, principalFrom } from '../../platform/index.js';
import type { HomeService } from '../services/HomeService.js';

export interface HomeRouterDeps {
  home: Pick<HomeService, 'view'>;
}

export function homeRouter({ home }: HomeRouterDeps): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    res.json(await home.view(principalFrom(req)));
  }));

  return router;
}
