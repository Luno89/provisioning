import { Router, type Request, type Response } from 'express';
import { asyncRoute } from '../../platform/index.js';
import type { MovedOn, SaveFrom } from '../services/DefinitionVersions.js';

const asked = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

const personOf = (req: Request): string => (req as unknown as { user: { id: string } }).user.id;

interface Refused { saved: false; problems: readonly unknown[]; movedOn?: MovedOn | undefined }

export interface VersionRoutes<Outcome extends { saved: true } | Refused> {
  kept: {
    versions(ownerId: string, id: string): Promise<unknown>;
    compare(ownerId: string, id: string, before: string, after: string): Promise<unknown>;
    version(ownerId: string, id: string, version: string): Promise<unknown>;
  };
  restore: (req: Request, at: { ownerId: string; id: string; version: string; how: SaveFrom }) => Promise<Outcome | undefined>;
  noSuchVersion: string;
  doesNotHold: string;
}

export function savedFrom(req: Request, personId: string): SaveFrom {
  const from = asked(req.query.from);
  return { by: { kind: 'person', id: personId }, ...(from !== undefined ? { from } : {}) };
}

export function refusedSave(res: Response, refused: Pick<Refused, 'problems' | 'movedOn'>, error: string): Response {
  return refused.movedOn ? res.status(409).json(refused.movedOn) : res.status(400).json({ error, problems: refused.problems });
}

export function savedAnswer(res: Response, { saved: _saved, ...answer }: { saved: true }): Response {
  return res.json(answer);
}

export function versionsRouter<Outcome extends { saved: true } | Refused>(routes: VersionRoutes<Outcome>): Router {
  const router = Router();
  const { kept, noSuchVersion } = routes;

  router.get('/:id/versions', asyncRoute(async (req: Request, res: Response) => {
    res.json({ versions: await kept.versions(personOf(req), String(req.params.id)) });
  }));

  router.get('/:id/versions/compare', asyncRoute(async (req: Request, res: Response) => {
    const [before, after] = [asked(req.query.before), asked(req.query.after)];
    if (before === undefined || after === undefined) return res.status(400).json({ error: 'Say which two versions to compare, as "before" and "after"' });
    const comparison = await kept.compare(personOf(req), String(req.params.id), before, after);
    if (!comparison) return res.status(404).json({ error: noSuchVersion });
    return res.json(comparison);
  }));

  router.get('/:id/versions/:version', asyncRoute(async (req: Request, res: Response) => {
    const opened = await kept.version(personOf(req), String(req.params.id), String(req.params.version));
    if (!opened) return res.status(404).json({ error: noSuchVersion });
    return res.json(opened);
  }));

  router.post('/:id/versions/:version/restore', asyncRoute(async (req: Request, res: Response) => {
    const ownerId = personOf(req);
    const outcome = await routes.restore(req, { ownerId, id: String(req.params.id), version: String(req.params.version), how: savedFrom(req, ownerId) });
    if (!outcome) return res.status(404).json({ error: noSuchVersion });
    if (!outcome.saved) return refusedSave(res, outcome, routes.doesNotHold);
    return savedAnswer(res, outcome as Extract<Outcome, { saved: true }>);
  }));

  return router;
}
