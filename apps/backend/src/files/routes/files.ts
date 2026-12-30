import { Router, type Request, type Response } from 'express';
import { asyncRoute, at, principalFrom, PROJECT_ASKS, trimmedText, type OpenRoute } from '../../platform/index.js';
import type { ProjectReach } from '../../projects/index.js';
import { DROP_TYPE } from '../lib/drops.js';
import { chatOfFile, cleanPath } from '../lib/file-places.js';
import type { FetchedPicture } from '../services/fetched-picture.js';
import type { FileScope, FileService, FilesOutcome } from '../services/FileService.js';
import { isShareDays, SHARE_DAYS } from '../lib/file-shares.js';
import { servingHeaders } from '../lib/file-serving.js';

export const FILE_TYPE_HEADER = 'x-file-type';

export interface FilesRouterDeps {
  files: FileService;
  projectReach: ProjectReach;
  getOwnedConversation: (ownerId: string, id: string) => Promise<{ id: string; projectId?: string | undefined } | undefined>;
  picture: (url: string, leaving: AbortSignal) => Promise<FetchedPicture>;
}

const userOf = (req: Request) => (req as unknown as { user: { id: string; email: string } }).user;

const answer = <T>(res: Response, outcome: FilesOutcome<T>, status = 200) => {
  if (outcome.ok) return res.status(status).json(outcome.value);
  const { ok: _ok, status: refusedWith, why, ...details } = outcome;
  return res.status(refusedWith).json({ error: why, ...details });
};

const lengthOf = (req: Request): number | undefined => {
  const length = req.headers['content-length'];
  return length ? Number(length) : undefined;
};

type FileWrite = 'message' | typeof PROJECT_ASKS.changeFiles;

export function filesRouter(deps: FilesRouterDeps): Router {
  const router = Router();

  const writing = async (req: Request, path: string): Promise<FileWrite> => {
    const chat = chatOfFile(path);
    if (req.params.scope !== 'projects' || !chat || req.query.replace === '1') return PROJECT_ASKS.changeFiles;
    const reach = await deps.projectReach(String(req.params.id ?? ''), principalFrom(req), 'message');
    if (!reach.ok) return PROJECT_ASKS.changeFiles;
    const conversation = await deps.getOwnedConversation(reach.project.ownerId, chat);
    return conversation?.projectId === reach.project.id ? 'message' : PROJECT_ASKS.changeFiles;
  };

  const placeOf = async (req: Request, res: Response, write: FileWrite = PROJECT_ASKS.changeFiles): Promise<{ ownerId: string; scope: FileScope } | undefined> => {
    const scope = req.params.scope;
    const asker = userOf(req).id;
    if (scope === 'mine') return { ownerId: asker, scope: { kind: 'person' } };
    if (scope === 'conversations') {
      const conversation = await deps.getOwnedConversation(asker, String(req.params.id ?? ''));
      if (!conversation) { res.status(404).json({ error: 'Conversation not found' }); return undefined; }
      return { ownerId: asker, scope: { kind: 'conversation', conversationId: conversation.id, ...(conversation.projectId ? { projectId: conversation.projectId } : {}) } };
    }
    if (scope !== 'projects') { res.status(404).json({ error: 'Not found' }); return undefined; }
    const reach = await deps.projectReach(String(req.params.id ?? ''), principalFrom(req), req.method === 'GET' ? PROJECT_ASKS.readFiles : write);
    if (!reach.ok) { res.status(reach.status).json({ error: reach.error }); return undefined; }
    return { ownerId: reach.project.ownerId, scope: { kind: 'project', project: reach.project } };
  };

  const pathOf = (req: Request, res: Response, key: string, allowRoot = false): string | undefined => {
    const query = req.query[key];
    const body = at(req.body, key);
    const raw = typeof query === 'string' ? query : typeof body === 'string' ? body : '';
    const cleaned = cleanPath(raw, { allowRoot });
    if (!cleaned.ok) { res.status(400).json({ error: cleaned.why }); return undefined; }
    return cleaned.path;
  };

  const placedAt = async (req: Request, res: Response, key: string, allowRoot = false) => {
    const place = await placeOf(req, res);
    if (!place) return undefined;
    const path = pathOf(req, res, key, allowRoot);
    return path === undefined ? undefined : { ...place, path };
  };

  const writtenAt = async (req: Request, res: Response) => {
    const path = pathOf(req, res, 'path');
    if (path === undefined) return undefined;
    const place = await placeOf(req, res, await writing(req, path));
    return place && { ...place, path };
  };

  router.get('/room',asyncRoute(async (_req, res) => {
    res.json(await deps.files.room());
  }));

  router.get('/shares', asyncRoute(async (req, res) => {
    res.json(await deps.files.shares(userOf(req).id));
  }));

  router.delete('/shares/:shareId', asyncRoute(async (req, res) => {
    answer(res, await deps.files.unshare(userOf(req).id, String(req.params.shareId ?? '')));
  }));

  router.get('/gifs', asyncRoute(async (req, res) => {
    res.json(await deps.files.ownGifs(userOf(req).id));
  }));

  router.delete('/gifs/:gifId', asyncRoute(async (req, res) => {
    answer(res, await deps.files.removeOwnGif(userOf(req).id, String(req.params.gifId ?? '')));
  }));

  router.get('/stored/:fileId',asyncRoute(async (req, res) => {
    const found = await deps.files.downloadById(userOf(req).id, String(req.params.fileId ?? ''));
    if (!found.ok) return answer(res, found);
    res.set(servingHeaders(found.value.contentType, found.value.name, req.query.inline === '1'));
    if (found.value.size !== undefined) res.setHeader('Content-Length', String(found.value.size));
    found.value.stream.pipe(res);
  }));

  router.get('/:scope/:id?/list', asyncRoute(async (req, res) => {
    const spot = await placedAt(req, res, 'dir', true);
    if (spot) answer(res, await deps.files.list(spot.ownerId, spot.scope, spot.path));
  }));

  router.get('/:scope/:id?/search', asyncRoute(async (req, res) => {
    const place = await placeOf(req, res);
    if (!place) return;
    answer(res, await deps.files.search(place.ownerId, place.scope, typeof req.query.q === 'string' ? req.query.q : ''));
  }));

  router.post('/:scope/:id?/folder', asyncRoute(async (req, res) => {
    const spot = await placedAt(req, res, 'path');
    if (spot) answer(res, await deps.files.makeFolder(spot.ownerId, spot.scope, spot.path), 201);
  }));

  router.post('/:scope/:id?/shares', asyncRoute(async (req, res) => {
    const spot = await placedAt(req, res, 'path');
    if (!spot) return;
    const days = at(req.body, 'days');
    if (!isShareDays(days)) return res.status(400).json({ error: `a link lasts ${SHARE_DAYS.join(', ')} days` });
    answer(res, await deps.files.share(spot.ownerId, spot.scope, spot.path, days), 201);
  }));

  router.put('/:scope/:id?/content', asyncRoute(async (req, res) => {
    const spot = await writtenAt(req, res);
    if (!spot) return;
    const type = String(req.headers[FILE_TYPE_HEADER] ?? 'application/octet-stream');
    const intoRoom = spot.scope.kind === 'conversation' || (spot.scope.kind === 'project' && chatOfFile(spot.path) !== undefined);
    answer(res, await deps.files.upload(spot.ownerId, spot.scope, spot.path, req, lengthOf(req), type, { replace: req.query.replace === '1', ...(intoRoom ? { postedBy: userOf(req).id } : {}) }), 201);
  }));

  router.post('/:scope/:id?/gif', asyncRoute(async (req, res) => {
    const spot = await writtenAt(req, res);
    if (!spot) return;
    const gif = trimmedText(at(req.body, 'gif'));
    if (!gif) return res.status(400).json({ error: 'which of your gifs is needed' });
    answer(res, await deps.files.postOwnGif(spot.ownerId, spot.scope, spot.path, userOf(req).id, gif), 201);
  }));

  router.post('/:scope/:id?/fetched', asyncRoute(async (req, res) => {
    const spot = await writtenAt(req, res);
    if (!spot) return;
    const url = trimmedText(at(req.body, 'url'));
    if (!url) return res.status(400).json({ error: 'a link to a picture is needed' });
    const leaving = new AbortController();
    res.on('close', () => leaving.abort());
    const picture = await deps.picture(url, leaving.signal).catch((err: unknown) => {
      if (leaving.signal.aborted) return undefined;
      throw err;
    });
    if (!picture) return;
    answer(res, picture.ok ? await deps.files.keepPicture(spot.ownerId, spot.scope, spot.path, { bytes: picture.bytes, type: picture.type }) : picture, 201);
  }));

  router.post('/:scope/:id?/drop', asyncRoute(async (req, res) => {
    if (!req.is(DROP_TYPE)) return res.status(415).json({ error: `Send a drop as ${DROP_TYPE}.` });
    const place = await placeOf(req, res);
    if (!place) return;
    answer(res, await deps.files.drop(place.ownerId, place.scope, req, lengthOf(req)), 201);
  }));

  router.get('/:scope/:id?/content', asyncRoute(async (req, res) => {
    const spot = await placedAt(req, res, 'path');
    if (!spot) return;
    const found = await deps.files.download(spot.ownerId, spot.scope, spot.path);
    if (!found.ok) return answer(res, found);
    res.set(servingHeaders(found.value.contentType, spot.path.split('/').pop() ?? spot.path, req.query.inline === '1'));
    if (found.value.size !== undefined) res.setHeader('Content-Length', String(found.value.size));
    found.value.stream.pipe(res);
  }));

  router.delete('/:scope/:id?/content', asyncRoute(async (req, res) => {
    const spot = await placedAt(req, res, 'path');
    if (spot) answer(res, await deps.files.remove(spot.ownerId, spot.scope, spot.path));
  }));

  router.post('/:scope/:id?/move', asyncRoute(async (req, res) => {
    const from = await placedAt(req, res, 'from');
    if (!from) return;
    const to = pathOf(req, res, 'to');
    if (to === undefined) return;
    answer(res, await deps.files.move(from.ownerId, from.scope, from.path, to));
  }));

  return router;
}

export const SHARE_OPEN: readonly OpenRoute[] = ['/:token'];

export function shareRouter(deps: { files: Pick<FileService, 'shared'> }): Router {
  const router = Router();
  router.get('/:token', asyncRoute(async (req, res) => {
    const found = await deps.files.shared(String(req.params.token ?? ''));
    if (!found.ok) return res.status(found.status).type('text/plain').send(found.why);
    res.set(servingHeaders(found.value.contentType, found.value.name, req.query.download !== '1'));
    if (found.value.size !== undefined) res.setHeader('Content-Length', String(found.value.size));
    found.value.stream.pipe(res);
  }));
  return router;
}
