import { Router, type Request } from 'express';
import { allowed, asyncRoute, authorize, principalFrom, PROJECT_ASKS, projectResource } from '../../platform/index.js';
import type { ConversationProject } from '../lib/conversations.js';
import { runsUnder, type TurnLogEntry, type TurnPlace } from '../lib/turn-log.js';

const userOf = (req: Request): { id: string } => (req as unknown as { user: { id: string } }).user;

export const RECENT_TURNS_HOURS = 24;
export const RECENT_TURNS_SHOWN = 50;

export function turnsRouter(deps: {
  log: {
    read(ownerId: string, turnId: string, after: number): Promise<TurnLogEntry[]>;
    recent(ownerId: string, since: string, limit: number): Promise<TurnLogEntry[]>;
    place(turnId: string): Promise<TurnPlace | undefined>;
    aboutBuilds(turnId: string): Promise<boolean>;
  };
  projects: () => Promise<readonly ConversationProject[]>;
  now?: (() => Date) | undefined;
}): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const since = new Date((deps.now?.() ?? new Date()).getTime() - RECENT_TURNS_HOURS * 3_600_000).toISOString();
    const firsts = await deps.log.recent(userOf(req).id, since, RECENT_TURNS_SHOWN);
    res.json({
      turns: firsts.map((entry) => {
        const started = entry.events.find((event) => event.type === 'run.started' && event.runId === entry.turnId) as { agentId?: string } | undefined;
        return { turnId: entry.turnId, at: entry.at, ...(started?.agentId ? { agentId: started.agentId } : {}) };
      }),
    });
  }));

  router.get('/:turnId', asyncRoute(async (req, res) => {
    const after = Number(req.query.after ?? 0);
    if (!Number.isInteger(after) || after < 0) return res.status(400).json({ error: 'after is a position in the log: a whole number, 0 or more' });
    const under = typeof req.query.under === 'string' && req.query.under.trim() ? req.query.under.trim() : undefined;
    const turnId = String(req.params.turnId ?? '');
    const principal = principalFrom(req);
    const place = await deps.log.place(turnId);
    const project = place?.projectId ? (await deps.projects()).find((held) => held.id === place.projectId && held.ownerId === place.ownerId) : undefined;
    const resource = project && projectResource(project);
    const ownerId = place && resource && allowed(principal, 'see', resource) ? place.ownerId : principal.id;
    if (resource && ownerId !== principal.id) {
      const builds = authorize(principal, PROJECT_ASKS.readBuilds, resource);
      if (!builds.allowed && (await deps.log.aboutBuilds(turnId))) return res.status(builds.status).json({ error: builds.error });
    }
    const read = await deps.log.read(ownerId, turnId, after);
    const entries = read.map(({ ownerId: _ownerId, ...entry }) => entry);
    if (!under) return res.json({ entries });
    return res.json(runsUnder(entries, under, req.query.alone === 'true'));
  }));

  return router;
}
