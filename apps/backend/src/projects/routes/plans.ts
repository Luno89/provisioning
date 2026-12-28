import { Router, type Request } from 'express';
import { allowed, asyncRoute, fieldsOf, principalFrom, PROJECT_ASKS, projectResource, type ProjectAction } from '../../platform/index.js';
import { treesOfPlan } from '../lib/plan-proposals.js';
import type { PlanService } from '../services/PlanService.js';
import { reachIn, type GroveStore } from './grove-reach.js';

export interface PlansRouterDeps {
  plans: PlanService;
  grove: GroveStore;
}

type PlanReached = { ownerId: string } | { status: 403 | 404; error: string };

const idOf = (req: Request): string => String(req.params.id ?? '');

const NO_PLAN: PlanReached = { status: 404, error: 'Plan not found' };

export function plansRouter(deps: PlansRouterDeps): Router {
  const router = Router();

  const ownersSeen = async (req: Request): Promise<string[]> => {
    const principal = principalFrom(req);
    const owners = (await deps.grove.getProjects())
      .filter((project) => project.ownerId !== undefined && project.ownerId !== principal.id && allowed(principal, 'see', projectResource(project)))
      .map((project) => project.ownerId!);
    return [...new Set(owners)];
  };

  const planReach = async (req: Request, action: ProjectAction): Promise<PlanReached> => {
    for (const owner of await ownersSeen(req)) {
      const proposal = await deps.plans.get(owner, idOf(req));
      if (!proposal) continue;
      const [treeId] = treesOfPlan(proposal);
      if (!treeId) return NO_PLAN;
      const reached = await reachIn(deps.grove, req, { tree: treeId }, action, 'Plan not found');
      if ('status' in reached) return reached;
      return reached.ownerId === owner ? { ownerId: owner } : NO_PLAN;
    }
    return { ownerId: principalFrom(req).id };
  };

  router.get('/', asyncRoute(async (req, res) => {
    const treeId = typeof req.query.treeId === 'string' ? req.query.treeId : undefined;
    if (treeId) {
      const reached = await reachIn(deps.grove, req, { tree: treeId }, PROJECT_ASKS.readBoard, 'Tree not found');
      if ('status' in reached) return res.status(reached.status).json({ error: reached.error });
      return res.json(await deps.plans.forTree(reached.ownerId, treeId));
    }
    const conversationId = typeof req.query.conversationId === 'string' ? req.query.conversationId : undefined;
    res.json(await deps.plans.list(principalFrom(req).id, conversationId));
  }));

  router.get('/:id', asyncRoute(async (req, res) => {
    const proposal = await deps.plans.get(principalFrom(req).id, idOf(req));
    if (!proposal) return res.status(404).json({ error: 'Plan not found' });
    res.json(proposal);
  }));

  router.post('/:id/approve', asyncRoute(async (req, res) => {
    const reached = await planReach(req, PROJECT_ASKS.workBoard);
    if ('status' in reached) return res.status(reached.status).json({ error: reached.error });
    const decided = await deps.plans.approve(reached.ownerId, idOf(req));
    if (!decided.ok) return res.status(decided.status).json({ error: decided.error });
    res.status(202).json(decided.proposal);
  }));

  router.post('/:id/reject', asyncRoute(async (req, res) => {
    const reached = await planReach(req, PROJECT_ASKS.workBoard);
    if ('status' in reached) return res.status(reached.status).json({ error: reached.error });
    const { reason } = fieldsOf(req.body);
    const decided = await deps.plans.reject(reached.ownerId, idOf(req), typeof reason === 'string' ? reason : undefined);
    if (!decided.ok) return res.status(decided.status).json({ error: decided.error });
    res.json(decided.proposal);
  }));

  return router;
}
