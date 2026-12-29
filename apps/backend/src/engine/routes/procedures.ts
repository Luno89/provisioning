import { Router, type Request, type Response } from 'express';
import { asyncRoute, fieldsOf } from '../../platform/index.js';
import type { ProcedureService } from '../services/ProcedureService.js';
import { refusedSave, savedFrom, versionsRouter } from './definition-saves.js';

export interface ProceduresRouterDeps {
  procedures: ProcedureService;
}

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

export function proceduresRouter(deps: ProceduresRouterDeps): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = userOf(req).id;
    const [listed, deleted] = await Promise.all([deps.procedures.list(ownerId), deps.procedures.deleted(ownerId)]);
    res.json({ ...listed, deleted });
  }));

  router.post('/check', asyncRoute(async (req: Request, res: Response) => {
    res.json({ problems: await deps.procedures.check(userOf(req).id, req.body) });
  }));

  router.get('/:id', asyncRoute(async (req: Request, res: Response) => {
    const found = await deps.procedures.get(userOf(req).id, String(req.params.id));
    if (!found) return res.status(404).json({ error: 'There is no procedure with that id' });
    return res.json(found);
  }));

  router.get('/:id/track-record', asyncRoute(async (req: Request, res: Response) => {
    res.json({ records: await deps.procedures.trackRecords(userOf(req).id, String(req.params.id)) });
  }));

  router.use(versionsRouter({
    kept: deps.procedures,
    restore: (_req, { ownerId, id, version, how }) => deps.procedures.restore(ownerId, id, version, how),
    answered: ({ procedure, contentName, problems }) => ({ procedure, contentName, problems }),
    noSuchVersion: 'There is no such version of that procedure',
    doesNotHold: 'That version does not check clean today',
  }));

  router.put('/:id/builder', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = userOf(req).id;
    const outcome = await deps.procedures.saveBuilderCode(ownerId, String(req.params.id), fieldsOf(req.body).code, savedFrom(req, ownerId));
    if (!outcome.saved) return refusedSave(res, outcome, 'The builder code does not make a procedure that checks clean');
    return res.json({ procedure: outcome.procedure, contentName: outcome.contentName, problems: outcome.problems });
  }));

  router.put('/:id', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = userOf(req).id;
    const outcome = await deps.procedures.save(ownerId, String(req.params.id), req.body, savedFrom(req, ownerId));
    if (!outcome.saved) return refusedSave(res, outcome, 'The procedure does not check clean');
    return res.json({ procedure: outcome.procedure, contentName: outcome.contentName, problems: outcome.problems });
  }));

  router.delete('/:id', asyncRoute(async (req: Request, res: Response) => {
    const removed = await deps.procedures.remove(userOf(req).id, String(req.params.id));
    if (!removed) return res.status(404).json({ error: 'You have no copy of that procedure to delete' });
    return res.json({ ok: true });
  }));

  return router;
}
