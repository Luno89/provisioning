import { Router, type Request, type Response } from 'express';
import { asyncRoute, PROJECT_ASKS } from '../../platform/index.js';
import type { ChatItem } from '../../engine/index.js';
import type { ItemChatService } from '../services/ItemChatService.js';
import { reachIn, type GroveStore } from './grove-reach.js';

const itemOf = (req: Request): ChatItem | undefined => {
  const kind = String(req.params.kind);
  const id = String(req.params.id);
  return kind === 'story' ? { kind, leafId: id } : kind === 'feature' ? { kind, branchId: id } : undefined;
};

export interface ItemChatsRouterDeps {
  items: Pick<ItemChatService, 'ensure'>;
  db: GroveStore;
}

export function itemChatsRouter(deps: ItemChatsRouterDeps): Router {
  const router = Router();

  router.post('/:kind/:id/chat', asyncRoute(async (req: Request, res: Response) => {
    const item = itemOf(req);
    if (!item) return res.status(404).json({ error: 'Only a story or a feature has its own chat' });
    const missing = `No such ${item.kind}`;
    const reached = await reachIn(deps.db, req, item.kind === 'story' ? { leaf: item.leafId } : { branch: item.branchId }, PROJECT_ASKS.readBoard, missing);
    if ('status' in reached) return res.status(reached.status).json({ error: reached.error });
    const chat = await deps.items.ensure(reached.ownerId, item);
    if (!chat) return res.status(404).json({ error: missing });
    return res.json({ id: chat.id, title: chat.title });
  }));

  return router;
}
