import { Router, type Request, type Response } from 'express';
import { asyncRoute, principalFrom } from '../../platform/index.js';
import { signedFrom } from '../../accounts/index.js';
import type { MachineService, Outcome } from '../services/MachineService.js';

const userOf = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;

const param = (req: Request, name: string): string => String(req.params[name] ?? '');

const answered = (res: Response, outcome: Outcome<unknown>): Response =>
  (outcome.ok ? res.json(outcome.value) : res.status(outcome.status).json({ error: outcome.error }));

export function localAgentsRouter(deps: {
  machines: Pick<MachineService, 'list' | 'createJoinCode' | 'setManualAgents' | 'setHiddenFolders' | 'setAgentSignIn' | 'installAdapter' | 'goesWith' | 'remove' | 'listDownloadedModels' | 'removeDownloadedModel'>;
}): Router {
  const { machines } = deps;
  const router = Router();

  router.get('/', asyncRoute(async (req: Request, res: Response) => {
    res.json(await machines.list(userOf(req).id));
  }));

  router.post('/join-code', asyncRoute(async (req: Request, res: Response) => {
    res.status(201).json(await machines.createJoinCode(userOf(req).id));
  }));

  router.put('/:id/agents', asyncRoute(async (req: Request, res: Response) => {
    answered(res, await machines.setManualAgents(userOf(req).id, param(req, 'id'), ((req.body ?? {}) as { agents?: unknown }).agents));
  }));

  router.put('/:id/hidden-folders', asyncRoute(async (req: Request, res: Response) => {
    answered(res, await machines.setHiddenFolders(userOf(req).id, param(req, 'id'), ((req.body ?? {}) as { folders?: unknown }).folders));
  }));

  router.put('/:id/agents/:agentId/sign-in', asyncRoute(async (req: Request, res: Response) => {
    answered(res, await machines.setAgentSignIn(userOf(req).id, param(req, 'id'), param(req, 'agentId'), ((req.body ?? {}) as { method?: unknown }).method));
  }));

  router.post('/:id/agents/:agentId/install', asyncRoute(async (req: Request, res: Response) => {
    answered(res, await machines.installAdapter(userOf(req).id, param(req, 'id'), param(req, 'agentId')));
  }));

  router.get('/:id/models', asyncRoute(async (req: Request, res: Response) => {
    answered(res, await machines.listDownloadedModels(principalFrom(req), param(req, 'id')));
  }));

  router.delete('/:id/models/:cache/:folder', asyncRoute(async (req: Request, res: Response) => {
    answered(res, await machines.removeDownloadedModel(principalFrom(req), param(req, 'id'), param(req, 'cache'), param(req, 'folder')));
  }));

  router.get('/:id/removal', asyncRoute(async (req: Request, res: Response) => {
    const going = await machines.goesWith(userOf(req).id, param(req, 'id'));
    if (!going) return res.status(404).json({ error: 'Device not found' });
    return res.json(going);
  }));

  router.delete('/:id', asyncRoute(async (req: Request, res: Response) => {
    if (!(await machines.remove(userOf(req).id, param(req, 'id'), signedFrom(req)))) return res.status(404).json({ error: 'Device not found' });
    res.json({ success: true });
  }));

  return router;
}
