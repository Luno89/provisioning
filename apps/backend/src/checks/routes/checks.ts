import { Router, type Request, type Response } from 'express';
import { asyncRoute, type OpenRoute } from '../../platform/index.js';
import type { ScriptedModelService } from '../services/ScriptedModelService.js';
import { SCRIPTED_MODEL, scriptedFrames } from '../lib/scripted-stream.js';

export { SCRIPTED_MODEL };

const userOf = (req: Request): { id: string } => (req as unknown as { user: { id: string } }).user;
const tokenOf = (req: Request): string => String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
const spaceOf = (req: Request): string => String(req.params.spaceId ?? '');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const CHECKS_OPEN: readonly OpenRoute[] = ['/scripted/:spaceId/v1/models', '/scripted/:spaceId/v1/chat/completions'];

export function checksRouter(deps: { scripted: ScriptedModelService }): Router {
  const router = Router();

  router.get('/scripted/:spaceId/v1/models', asyncRoute(async (req: Request, res: Response) => {
    if (!(await deps.scripted.knows(spaceOf(req), tokenOf(req)))) return res.status(401).json({ error: { message: 'that is not this check\'s key' } });
    return res.json({ object: 'list', data: [{ id: SCRIPTED_MODEL, object: 'model' }] });
  }));

  router.post('/scripted/:spaceId/v1/chat/completions', asyncRoute(async (req: Request, res: Response) => {
    const outcome = await deps.scripted.answer(spaceOf(req), tokenOf(req), req.body);
    if ('refused' in outcome) return res.status(outcome.refused).json({ error: { message: outcome.error } });
    if ('miss' in outcome) return res.status(422).json({ error: { message: outcome.miss } });

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (const frame of scriptedFrames(outcome.answer, JSON.stringify(req.body ?? {}).length, (index) => `call_${Date.now().toString(36)}_${index}`)) {
      if (res.destroyed) return undefined;
      res.write(frame.data);
      if (frame.pauseMs) await sleep(frame.pauseMs);
    }
    res.end();
    return undefined;
  }));

  router.get('/model-requests', asyncRoute(async (req: Request, res: Response) => {
    res.json({ requests: await deps.scripted.requests(userOf(req).id) });
  }));

  return router;
}
