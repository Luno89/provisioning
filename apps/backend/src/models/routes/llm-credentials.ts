import { Router, type Request } from 'express';
import { asyncRoute, at, type Database, encryptValue, failureOf, isRecord, type JsonRecord, listAt, type ModelEndpointMetadata, parseCookie, type SecretKey, textAt } from '../../platform/index.js';
import { ignore } from '@koala/engine-core/failures';
import type { CredentialService } from '../../infrastructure/index.js';
import { v4 as uuidv4 } from 'uuid';
import {
  authUrl, checkCallback, connectedRedirect, CONNECT_COOKIE, CONNECT_COOKIE_MS, CONNECT_PATH, exchangeBody, exchangeProblem,
  failedRedirect, keyFrom, newPending, OPENROUTER_URL, openPending, openRouterKeysUrl, sealPending,
} from '../lib/openrouter-connect.js';
import { buildIntelligenceIndex, intelligenceFor, type AaModel } from '../lib/intelligence-index.js';

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

interface GatewayPreset {
  label: string;
  baseUrl: string;
  docsUrl: string;
  modelListAuth: boolean; // true if model list endpoint needs the api key
  icon: string;
  color: string;
}

const GATEWAY_PRESETS: Record<string, GatewayPreset> = {
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    docsUrl: 'https://openrouter.ai/keys',
    modelListAuth: false,
    icon: '◇',
    color: '#FF6600',
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    docsUrl: 'https://console.groq.com/keys',
    modelListAuth: false,
    icon: '⚡',
    color: '#F55036',
  },
  together: {
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    docsUrl: 'https://api.together.ai/settings/api-keys',
    modelListAuth: false,
    icon: '◆',
    color: '#FF6B6B',
  },
  mistral: {
    label: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    docsUrl: 'https://console.mistral.ai/api-keys/',
    modelListAuth: true,
    icon: '◈',
    color: '#FF9900',
  },
};

interface ModelEntry {
  id: string;
  name?: string;
  context_length?: number;
  /** Per-token, as decimal strings — "0.00001" is $10 per million. */
  pricing?: { prompt?: string; completion?: string };
}

export interface ModelPricing {
  promptPerMTok: number;
  completionPerMTok: number;
}

/**
 * Per-token decimal string to dollars per million tokens.
 *
 * A gateway uses a negative price for "variable" or "auto-routed", which is not a number we can
 * show, so it reads the same as absent rather than as free.
 */
function perMillion(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const perToken = Number(raw);
  if (!Number.isFinite(perToken) || perToken < 0) return undefined;
  return perToken * 1_000_000;
}

const priceText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined;

const aaModelOf = (record: JsonRecord): AaModel => {
  const { id, slug, name, evaluations, ...rest } = record;
  return {
    ...rest,
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof slug === 'string' ? { slug } : {}),
    ...(typeof name === 'string' ? { name } : {}),
    ...(isRecord(evaluations) ? { evaluations } : {}),
  };
};

function modelEntryOf(raw: unknown): ModelEntry | undefined {
  const id = textAt(raw, 'id');
  if (!id) return undefined;
  const name = textAt(raw, 'name');
  const context = at(raw, 'context_length');
  const pricing = at(raw, 'pricing');
  const prompt = priceText(at(pricing, 'prompt'));
  const completion = priceText(at(pricing, 'completion'));
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(typeof context === 'number' ? { context_length: context } : {}),
    ...(pricing !== undefined ? { pricing: { ...(prompt !== undefined ? { prompt } : {}), ...(completion !== undefined ? { completion } : {}) } } : {}),
  };
}

export function pricingOf(entry: ModelEntry): ModelPricing | undefined {
  const promptPerMTok = perMillion(entry.pricing?.prompt);
  const completionPerMTok = perMillion(entry.pricing?.completion);
  if (promptPerMTok === undefined || completionPerMTok === undefined) return undefined;
  return { promptPerMTok, completionPerMTok };
}

async function fetchModelList(
  baseUrl: string,
  apiKey: string | undefined,
  needsAuth: boolean,
): Promise<{
  models: { id: string; contextTokens?: number; label?: string; pricing?: ModelPricing }[];
  error?: string;
}> {
  const url = `${baseUrl.replace(/\/$/, '')}/models`;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (needsAuth) {
    if (!apiKey) return { models: [], error: 'API key is required for this provider' };
    headers.authorization = `Bearer ${apiKey}`;
  }

  try {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      const text = await res.text().catch(ignore('a refusal whose body cannot be read is reported by its status alone')) ?? '';
      return { models: [], error: `Provider returned ${res.status}: ${text.slice(0, 200)}` };
    }
    const body: unknown = await res.json();
    const listed = at(body, 'data') !== undefined ? listAt(body, 'data') : listAt(body, 'models');
    const models = listed.map(modelEntryOf).filter((m): m is ModelEntry => m !== undefined).map((m) => {
      const pricing = pricingOf(m);
      return {
        id: m.id,
        label: m.name ?? m.id,
        // Spread rather than assign undefined: `exactOptionalPropertyTypes` treats an explicit
        // undefined as a value, and the field is declared optional.
        // The window the gateway reports, not a capped copy of it. This was clamped to 200k,
        // which understated a million-token model fivefold — and `contextPressure` divides BY the
        // window, so the clamp made long-context models trim and hand off far earlier than they
        // needed to. `fittedMaxTokens` is bounded by the pack's ceiling either way.
        ...(m.context_length ? { contextTokens: m.context_length } : {}),
        ...(pricing ? { pricing } : {}),
      };
    });
    return { models };
  } catch (err) {
    return { models: [], error: (err as Error | undefined)?.message ?? 'Failed to reach provider' };
  }
}


const AA_MODELS_URL = 'https://artificialanalysis.ai/api/v2/data/llms/models';

type Scores = { scores: Map<string, number>; notRead?: string };

async function intelligenceIndex(
  credentials: Credentials | undefined,
  userId: string,
): Promise<Scores> {
  const none = (notRead: string): Scores => ({ scores: new Map(), notRead });
  let apiKey: unknown;
  try {
    apiKey = (await credentials?.resolveCredentials(userId, 'artificialanalysis'))?.env.ARTIFICIALANALYSIS_API_KEY;
  } catch (err) {
    return none(`your Artificial Analysis key could not be read: ${(err as Error).message}`);
  }
  if (!apiKey) return none('no Artificial Analysis key is saved');
  let res: Response;
  try {
    res = await fetch(AA_MODELS_URL, { headers: { accept: 'application/json', 'x-api-key': String(apiKey) } });
  } catch (err) {
    return none(`Artificial Analysis could not be reached: ${failureOf(err).reason}`);
  }
  if (!res.ok) return none(`Artificial Analysis answered ${res.status}`);
  const body: unknown = await res.json();
  return { scores: buildIntelligenceIndex(listAt(body, 'data').filter(isRecord).map(aaModelOf)) };
}

async function connectPreset(
  db: Pick<Database, 'models'>,
  dataKey: SecretKey,
  userId: string,
  preset: GatewayPreset,
  apiKey: string | undefined,
): Promise<{ endpoints: unknown[] } | { error: string }> {
  const { models, error } = await fetchModelList(preset.baseUrl, apiKey, preset.modelListAuth);
  if (error) return { error };
  if (models.length === 0) return { error: 'No models returned from provider' };

  for (const e of await db.models.getModelEndpoints()) {
    if (e.ownerId === userId && e.baseUrl === preset.baseUrl) await db.models.deleteModelEndpoint(e.id);
  }

  for (const m of models) {
    await db.models.saveModelEndpoint({
      id: uuidv4(),
      ownerId: userId,
      name: `${preset.label} · ${m.id}`,
      baseUrl: preset.baseUrl,
      model: m.id,
      ...(apiKey ? { apiKeyEnc: encryptValue(String(apiKey), dataKey) } : {}),
      ...(m.contextTokens ? { contextTokens: m.contextTokens } : {}),
      ...(m.pricing ? { pricing: m.pricing } : {}),
      createdAt: new Date().toISOString(),
    });
  }

  const fresh = await db.models.getModelEndpoints();
  return { endpoints: fresh.filter((e) => e.ownerId === userId) };
}

type Credentials = Pick<CredentialService, 'resolveCredentials'>;

export interface LlmCredentialsRouterDeps {
  db: Pick<Database, 'models'>;
  dataKey: SecretKey;
  credentialService?: Credentials | undefined;
  publicUrl?: string | undefined;
  appUrl?: string | undefined;
  openRouterUrl?: string | undefined;
  modelsChanged: (ownerId: string) => void;
}

const ownEndpoints = (endpoints: ModelEndpointMetadata[], userId: string): ModelEndpointMetadata[] =>
  endpoints.filter((e) => e.ownerId === userId);

export function llmCredentialsRouter(deps: LlmCredentialsRouterDeps): Router {
  const { db, dataKey, credentialService } = deps;
  const publicUrl: string = deps.publicUrl ?? 'http://localhost:3001';
  const appUrl: string = deps.appUrl ?? publicUrl;
  const openRouterUrl: string = deps.openRouterUrl || OPENROUTER_URL;
  const router = Router();

  router.get('/llm', asyncRoute(async (req, res) => {
    const endpoints = await db.models.getModelEndpoints();
    const userId = userOf(req).id;
    const userEndpoints = ownEndpoints(endpoints, userId);
    const gateways = Object.entries(GATEWAY_PRESETS).map(([key, preset]) => {
      const models = userEndpoints.filter((e) =>
        e.name?.startsWith(`${preset.label} · `) || e.baseUrl === preset.baseUrl,
      );
      return { provider: key, ...preset, modelCount: models.length, hasKey: models.some((m) => Boolean(m.apiKeyEnc)) };
    });
    res.json({ providers: gateways });
  }));

  router.post('/llm', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    const provider = textAt(req.body, 'provider');
    const apiKey = textAt(req.body, 'apiKey');
    const baseUrl = textAt(req.body, 'baseUrl');
    const model = textAt(req.body, 'model');

    if (!provider) return res.status(400).json({ error: 'provider is required' });
    const preset: GatewayPreset | undefined = GATEWAY_PRESETS[provider as keyof typeof GATEWAY_PRESETS];

    let effectiveBaseUrl: string;
    let isCustom = false;

    if (preset) {
      effectiveBaseUrl = preset.baseUrl;
    } else if (provider === 'custom') {
      if (!baseUrl) return res.status(400).json({ error: 'baseUrl is required for custom endpoints' });
      effectiveBaseUrl = String(baseUrl).replace(/\/$/, '');
      isCustom = true;
    } else {
      return res.status(400).json({ error: `Unknown provider: ${provider}` });
    }

    if (isCustom) {
      if (!model) return res.status(400).json({ error: 'model is required for custom endpoints' });
      const label = apiKey ? `Custom · ${model}` : model;
      const existing = ownEndpoints(await db.models.getModelEndpoints(), userId);
      const found = existing.find((e) => e.name === label && e.baseUrl === effectiveBaseUrl && e.model === model);
      if (!found) {
        await db.models.saveModelEndpoint({
          id: uuidv4(),
          ownerId: userId,
          name: label,
          baseUrl: effectiveBaseUrl,
          model,
          ...(apiKey ? { apiKeyEnc: encryptValue(String(apiKey), dataKey) } : {}),
          createdAt: new Date().toISOString(),
        });
        deps.modelsChanged(userId);
      }
      const endpoints = await db.models.getModelEndpoints();
      return res.json({ endpoints: ownEndpoints(endpoints, userId) });
    }

    /**
     * Reachable only when `preset` matched — the branches above either set `isCustom` and returned,
     * or 400'd on an unknown provider. `isCustom` is a boolean, so it carries that narrowing where
     * the compiler cannot follow it; this restates it as a check the compiler can.
     */
    if (!preset) return res.status(400).json({ error: `Unknown provider: ${provider}` });

    const saved = await connectPreset(db, dataKey, userId, preset, apiKey);
    if ('error' in saved) return res.status(400).json({ error: saved.error });
    deps.modelsChanged(userId);
    res.json({ endpoints: saved.endpoints });
  }));

  router.get('/llm/openrouter/connect', (req, res) => {
    const pending = newPending(userOf(req).id);
    res.cookie(CONNECT_COOKIE, sealPending(pending, dataKey), {
      httpOnly: true, sameSite: 'lax', secure: publicUrl.startsWith('https://'), path: CONNECT_PATH, maxAge: CONNECT_COOKIE_MS, encode: String,
    });
    res.redirect(authUrl(pending, `${publicUrl}${CONNECT_PATH}/callback`, openRouterUrl));
  });

  router.get('/llm/openrouter/callback', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    res.clearCookie(CONNECT_COOKIE, { path: CONNECT_PATH });
    const checked = checkCallback(req.query, openPending(parseCookie(req.headers.cookie, CONNECT_COOKIE), dataKey), userId);
    if (!checked.ok) return res.redirect(failedRedirect(appUrl, checked.problem));
    const preset = GATEWAY_PRESETS.openrouter!;
    try {
      const answer = await fetch(openRouterKeysUrl(openRouterUrl), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: exchangeBody(checked.code, checked.verifier),
      });
      const text = await answer.text();
      if (!answer.ok) return res.redirect(failedRedirect(appUrl, exchangeProblem(answer.status, text)));
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = undefined; }
      const key = keyFrom(body);
      if (!key) return res.redirect(failedRedirect(appUrl, 'OpenRouter answered without a key. Nothing was connected.'));
      const saved = await connectPreset(db, dataKey, userId, preset, key);
      if ('error' in saved) return res.redirect(failedRedirect(appUrl, saved.error));
      deps.modelsChanged(userId);
      res.redirect(connectedRedirect(appUrl));
    } catch (err) {
      res.redirect(failedRedirect(appUrl, `Could not reach OpenRouter: ${(err as Error).message}`));
    }
  }));

  /**
   * Re-read a gateway's model list onto the rows already stored, without touching the key.
   *
   * Rows written before a field existed — pricing, context window — would otherwise only be
   * backfilled by deleting and re-adding the gateway, which means re-entering the key and
   * regenerating every row id, breaking any pack or account default that names one. These presets
   * publish their model list unauthenticated, so the refresh needs no credential at all.
   */
  router.post('/llm/:provider/refresh', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    const { provider } = req.params;
    const preset: GatewayPreset | undefined = GATEWAY_PRESETS[provider as keyof typeof GATEWAY_PRESETS];
    if (!preset) return res.status(400).json({ error: `Unknown provider: ${provider}` });

    const mine = (await db.models.getModelEndpoints())
      .filter((e) => e.ownerId === userId && e.baseUrl === preset.baseUrl);
    if (mine.length === 0) {
      return res.status(404).json({ error: `${preset.label} is not set up on this account` });
    }

    const { models, error } = await fetchModelList(preset.baseUrl, undefined, preset.modelListAuth);
    if (error) return res.status(400).json({ error });

    const fresh = new Map(models.map((m) => [m.id, m]));
    const { scores, notRead } = await intelligenceIndex(credentialService, userId);

    let updated = 0;
    let scored = 0;
    for (const row of mine) {
      const match = row.model ? fresh.get(row.model) : undefined;
      if (!match) continue;
      const intelligence = row.model ? intelligenceFor(row.model, scores) : undefined;
      if (intelligence !== undefined) scored++;
      await db.models.saveModelEndpoint({
        ...row,
        ...(match.contextTokens ? { contextTokens: match.contextTokens } : {}),
        ...(match.pricing ? { pricing: match.pricing } : {}),
        ...(intelligence !== undefined ? { intelligence } : {}),
      });
      updated++;
    }

    res.json({
      updated,
      unmatched: mine.length - updated,
      total: mine.length,
      scored,
      scoresAvailable: scores.size,
      ...(notRead ? { scoresNotRead: notRead } : {}),
    });
  }));

  router.delete('/llm/:provider', asyncRoute(async (req, res) => {
    const userId = userOf(req).id;
    const { provider } = req.params;
    const preset: GatewayPreset | undefined = GATEWAY_PRESETS[provider as keyof typeof GATEWAY_PRESETS];
    if (!preset && provider !== 'custom') {
      return res.status(400).json({ error: `Unknown provider: ${provider}` });
    }

    const baseUrl = preset ? preset.baseUrl : undefined;
    const all = await db.models.getModelEndpoints();
    let removed = 0;
    for (const e of all) {
      if (e.ownerId === userId && (preset ? e.baseUrl === baseUrl : provider === 'custom')) {
        await db.models.deleteModelEndpoint(e.id);
        removed++;
      }
    }
    res.json({ removed });
  }));

  return router;
}