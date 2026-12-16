import { Router, type Request, type Response } from 'express';
import { asyncRoute, at, authorize, principalFrom, signedInUser, type ModelServerAppType } from '../../platform/index.js';
import type { ImageParserScope, ToolCallParsers } from '../services/ToolCallParsers.js';

export interface ToolCallParsersRouterDeps {
  parsers: Pick<ToolCallParsers, 'list' | 'pick'>;
}

const APP_TYPES = new Set<ModelServerAppType>(['vllm', 'tabbyapi', 'radiance']);
const VENDORS = new Set<'nvidia' | 'amd'>(['nvidia', 'amd']);

function scopeFrom(source: Record<string, unknown>): { scope: ImageParserScope } | { error: string } {
  const rawAppType = source.appType;
  const rawVendor = source.vendor;
  const rawImage = source.image;
  const rawWebTag = source.webTag;
  const rawTabbyTag = source.tabbyImageTag;

  if (rawAppType !== undefined && (typeof rawAppType !== 'string' || !APP_TYPES.has(rawAppType as ModelServerAppType))) {
    return { error: 'appType must be vllm, tabbyapi or radiance' };
  }
  if (rawVendor !== undefined && (typeof rawVendor !== 'string' || !VENDORS.has(rawVendor as 'nvidia' | 'amd'))) {
    return { error: 'vendor must be nvidia or amd' };
  }
  if (rawImage !== undefined && typeof rawImage !== 'string') return { error: 'image must be text' };
  if (rawWebTag !== undefined && typeof rawWebTag !== 'string') return { error: 'webTag must be text' };
  if (rawTabbyTag !== undefined && typeof rawTabbyTag !== 'string') return { error: 'tabbyImageTag must be text' };

  const scope: ImageParserScope = {
    ...(rawAppType !== undefined ? { appType: rawAppType as ModelServerAppType } : {}),
    ...(rawVendor !== undefined ? { vendor: rawVendor as 'nvidia' | 'amd' } : {}),
    ...(rawImage !== undefined && rawImage.trim() ? { image: rawImage.trim() } : {}),
    ...(rawWebTag !== undefined && rawWebTag.trim() ? { webTag: rawWebTag.trim() } : {}),
    ...(rawTabbyTag !== undefined && rawTabbyTag.trim() ? { tabbyImageTag: rawTabbyTag.trim() } : {}),
  };
  return { scope };
}

function queryValues(query: Request['query']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['appType', 'vendor', 'image', 'webTag', 'tabbyImageTag'] as const) {
    const value = query[key];
    if (value !== undefined && value !== '') out[key] = value;
  }
  return out;
}

export function toolCallParsersRouter(deps: ToolCallParsersRouterDeps): Router {
  const router = Router();

  router.get('/', asyncRoute(async (req, res) => {
    const allowed = authorize(principalFrom(req), 'read', { kind: 'model-parsers' });
    if (!allowed.allowed) return res.status(allowed.status).json({ error: allowed.error });
    const parsed = scopeFrom(queryValues(req.query));
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    return res.json((await deps.parsers.list(parsed.scope)).map(({ parser, label }) => ({ parser, label })));
  }));

  const handlePick = async (req: Request, res: Response, forceRefresh: boolean) => {
    const model = at(req.body, 'model');
    const token = at(req.body, 'hfToken');
    const revision = at(req.body, 'revision');
    const rawRefresh = at(req.body, 'refresh');
    const refresh = forceRefresh || rawRefresh === true;

    const allowed = authorize(principalFrom(req), refresh ? 'refresh' : 'read', { kind: 'model-parsers' });
    if (!allowed.allowed) return res.status(allowed.status).json({ error: allowed.error });
    if (typeof model !== 'string' || !model.trim()) return res.status(400).json({ error: 'model must be the model\'s name on Hugging Face' });
    if (token !== undefined && typeof token !== 'string') return res.status(400).json({ error: 'hfToken must be text' });
    if (revision !== undefined && typeof revision !== 'string') return res.status(400).json({ error: 'revision must be text' });
    if (!forceRefresh && rawRefresh !== undefined && typeof rawRefresh !== 'boolean') return res.status(400).json({ error: 'refresh must be true or false' });

    const bodyRecord = typeof req.body === 'object' && req.body !== null ? req.body as Record<string, unknown> : {};
    const parsed = scopeFrom(bodyRecord);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });

    return res.json(await deps.parsers.pick(model.trim(), {
      ownerId: signedInUser(req).id,
      ...(token !== undefined ? { token } : {}),
      ...(revision !== undefined && revision.trim() ? { revision: revision.trim() } : {}),
      ...parsed.scope,
      ...(refresh ? { refresh: true } : {}),
    }));
  };

  router.post('/pick', asyncRoute(async (req, res) => handlePick(req, res, false)));
  router.post('/refresh', asyncRoute(async (req, res) => handlePick(req, res, true)));

  return router;
}
