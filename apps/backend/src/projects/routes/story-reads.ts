import { Router, type Request, type Response } from 'express';
import { asyncRoute, PROJECT_ASKS, treeOfGroveRun } from '../../platform/index.js';
import { treeOf, type GroveReached, type GroveRef } from '../lib/grove-view.js';
import { runInTurn, type StoryReads } from '../services/StoryReads.js';
import { idOf, reachIn, userOf, type GroveStore } from './grove-reach.js';

export interface StoryReadsRouterDeps {
  db: GroveStore;
  reads: StoryReads;
  aboutBuilds: (turnId: string) => Promise<boolean>;
}

const RUNS_AT_ONCE = 100;
const NO_WORK = 'There is no such work.';

export function storyReadsRouter({ db, reads, aboutBuilds }: StoryReadsRouterDeps): Router {
  const router = Router();

  const refused = (res: Response, reached: Extract<GroveReached, { status: number }>) => res.status(reached.status).json({ error: reached.error });

  const workOf = async (turnId: string): Promise<GroveRef | undefined> => {
    const id = treeOfGroveRun(turnId);
    if (id !== undefined) return (await db.getTrees()).some((tree) => tree.id === id) ? { tree: id } : undefined;
    const story = (await db.getLeaves()).find((leaf) => leaf.runId === turnId);
    return story && { leaf: story.id };
  };

  const turnReached = async (req: Request, turnId: string): Promise<GroveReached> => {
    const work = await workOf(turnId);
    if (!work) return { status: 404, error: NO_WORK };
    const reached = await reachIn(db, req, work, PROJECT_ASKS.readBoard, NO_WORK);
    if ('status' in reached || reached.ownerId === userOf(req).id || !(await aboutBuilds(turnId))) return reached;
    return reachIn(db, req, work, PROJECT_ASKS.readBuilds, NO_WORK);
  };

  router.get('/turns/:turnId/runs/:runId/procedure', asyncRoute(async (req: Request, res: Response) => {
    const { turnId, runId } = req.params as { turnId: string; runId: string };
    const reached = await turnReached(req, turnId);
    if ('status' in reached) return refused(res, reached);
    if (!runInTurn(turnId, runId)) return res.status(404).json({ error: 'This work has no such run.' });
    const drawing = await reads.drawing(reached.ownerId, runId, reached.ownerId === userOf(req).id);
    return drawing ? res.json(drawing) : res.status(404).json({ error: 'Koala no longer keeps the steps this run worked by.' });
  }));

  router.get('/turns/:turnId/endings', asyncRoute(async (req: Request, res: Response) => {
    const turnId = String(req.params.turnId);
    const reached = await turnReached(req, turnId);
    if ('status' in reached) return refused(res, reached);
    const ids = String(req.query.ids ?? '').split(',').map((id) => id.trim()).filter(Boolean).slice(0, RUNS_AT_ONCE);
    return res.json({ endings: await reads.endings(reached.ownerId, turnId, ids) });
  }));

  router.get('/leaves/:id/document', asyncRoute(async (req: Request, res: Response) => {
    const reached = await reachIn(db, req, { leaf: idOf(req) }, PROJECT_ASKS.readBoard, 'There is no such story.');
    if ('status' in reached) return refused(res, reached);
    const [trees, branches, leaves] = await Promise.all([db.getTrees(), db.getBranches(), db.getLeaves()]);
    const leaf = leaves.find((held) => held.id === idOf(req));
    const tree = treeOf({ trees, branches, leaves }, { leaf: idOf(req) });
    if (!leaf || !tree) return res.status(404).json({ error: 'There is no such story.' });
    const read = await reads.document(reached.ownerId, tree.id, leaf, String(req.query.path ?? ''));
    return read.ok ? res.json(read.document) : res.status(read.status).json({ error: read.error });
  }));

  router.get('/trees/:id/worked-by', asyncRoute(async (req: Request, res: Response) => {
    const reached = await reachIn(db, req, { tree: idOf(req) }, PROJECT_ASKS.readBoard, 'There is no such plan.');
    if ('status' in reached) return refused(res, reached);
    const tree = (await db.getTrees()).find((held) => held.id === idOf(req) && held.ownerId === reached.ownerId);
    if (!tree) return res.status(404).json({ error: 'There is no such plan.' });
    return res.json(await reads.workedBy(reached.ownerId, tree.type));
  }));

  return router;
}
