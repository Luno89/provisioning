import { Router, type Request, type Response } from 'express';
import { asyncRoute, fieldsOf, principalFrom, trimmedText } from '../../platform/index.js';
import type { DesignChoice } from '../lib/designs.js';
import type { ProjectReach } from '../lib/project-reach.js';
import type { DesignOutcome, DesignService } from '../services/DesignService.js';
import { reachedIn } from './reached.js';

export interface DesignsRouterDeps {
  designs: Pick<DesignService, 'list' | 'pages' | 'change' | 'approve' | 'takeBack'>;
  projectReach: ProjectReach;
}

const designOf = (req: Request): string => String(req.params.designId ?? '');

const choiceFrom = (asked: { option?: unknown; version?: unknown }): DesignChoice => ({ optionId: trimmedText(asked.option) ?? '', version: Number(asked.version) });

const answer = <T>(res: Response, outcome: DesignOutcome<T>, shaped: (value: T) => unknown) =>
  (outcome.ok ? res.json(shaped(outcome.value)) : res.status(outcome.status).json({ error: outcome.error }));

export function designsRouter({ designs, projectReach }: DesignsRouterDeps): Router {
  const router = Router();
  const reached = reachedIn(projectReach);

  router.get('/:id/designs', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'see');
    if (!project) return undefined;
    return res.json({ designs: await designs.list(principalFrom(req), project) });
  }));

  router.get('/:id/designs/:designId/pages', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'see');
    if (!project) return undefined;
    return answer(res, await designs.pages(project, designOf(req), choiceFrom(req.query)), (pages) => ({ pages }));
  }));

  router.post('/:id/designs/:designId/versions', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'message');
    if (!project) return undefined;
    const body = fieldsOf(req.body);
    return answer(res.status(201), await designs.change(principalFrom(req), project, designOf(req), choiceFrom(body), body.pages), (value) => value);
  }));

  router.post('/:id/designs/:designId/approval', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'approve-designs');
    if (!project) return undefined;
    return answer(res, await designs.approve(principalFrom(req), project, designOf(req), choiceFrom(fieldsOf(req.body))), (value) => value);
  }));

  router.delete('/:id/designs/:designId/approval', asyncRoute(async (req: Request, res: Response) => {
    const project = await reached(req, res, 'approve-designs');
    if (!project) return undefined;
    return answer(res, await designs.takeBack(principalFrom(req), project, designOf(req)), (value) => value);
  }));

  return router;
}
