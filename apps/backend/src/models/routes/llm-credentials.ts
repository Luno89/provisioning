import { Router, type Request, type Response } from 'express';
import { asyncRoute, type Database, parseCookie, type SecretKey, textAt } from '../../platform/index.js';
import {
  authUrl, checkCallback, connectedRedirect, CONNECT_COOKIE, CONNECT_COOKIE_MS, CONNECT_PATH, exchangeBody, exchangeProblem,
  failedRedirect, keyFrom, newPending, OPENROUTER_URL, openPending, openRouterKeysUrl, sealPending,
} from '../lib/openrouter-connect.js';
import type { EndpointRules } from '../lib/endpoint-url-safety.js';
import { EndpointProviders, type Credentials, type Refusal } from '../services/EndpointProviders.js';

const userOf = (req: Request): { id: string } =>
  (req as unknown as { user: { id: string } }).user;

const isRefusal = (result: object): result is Refusal => 'error' in result;

const answer = (res: Response, result: object) =>
  isRefusal(result) ? res.status(result.status).json({ error: result.error }) : res.json(result);

export interface LlmCredentialsRouterDeps {
  db: Pick<Database, 'models' | 'machines'>;
  dataKey: SecretKey;
  endpointRules: EndpointRules;
  credentialService?: Credentials | undefined;
  publicUrl?: string | undefined;
  appUrl?: string | undefined;
  openRouterUrl?: string | undefined;
  modelsChanged: (ownerId: string) => void;
}

export function llmCredentialsRouter(deps: LlmCredentialsRouterDeps): Router {
  const { dataKey } = deps;
  const providers = new EndpointProviders(deps.db, dataKey, deps.endpointRules, deps.modelsChanged, deps.credentialService);
  const publicUrl: string = deps.publicUrl ?? 'http://localhost:3001';
  const appUrl: string = deps.appUrl ?? publicUrl;
  const openRouterUrl: string = deps.openRouterUrl || OPENROUTER_URL;
  const router = Router();

  router.get('/llm', asyncRoute(async (req, res) => {
    res.json({ providers: await providers.list(userOf(req).id) });
  }));

  router.post('/llm', asyncRoute(async (req, res) => {
    answer(res, await providers.connect(userOf(req).id, {
      provider: textAt(req.body, 'provider'),
      apiKey: textAt(req.body, 'apiKey'),
      baseUrl: textAt(req.body, 'baseUrl'),
      model: textAt(req.body, 'model'),
      machineId: textAt(req.body, 'machineId'),
      port: textAt(req.body, 'port'),
    }));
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
    try {
      const exchanged = await fetch(openRouterKeysUrl(openRouterUrl), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: exchangeBody(checked.code, checked.verifier),
      });
      const text = await exchanged.text();
      if (!exchanged.ok) return res.redirect(failedRedirect(appUrl, exchangeProblem(exchanged.status, text)));
      let body: unknown;
      try { body = JSON.parse(text); } catch { body = undefined; }
      const key = keyFrom(body);
      if (!key) return res.redirect(failedRedirect(appUrl, 'OpenRouter answered without a key. Nothing was connected.'));
      const saved = await providers.connectWithKey(userId, 'openrouter', key);
      if ('error' in saved) return res.redirect(failedRedirect(appUrl, saved.error));
      res.redirect(connectedRedirect(appUrl));
    } catch (err) {
      res.redirect(failedRedirect(appUrl, `Could not reach OpenRouter: ${(err as Error).message}`));
    }
  }));

  router.post('/llm/:provider/refresh', asyncRoute(async (req, res) => {
    answer(res, await providers.refresh(userOf(req).id, String(req.params.provider)));
  }));

  router.delete('/llm/:provider', asyncRoute(async (req, res) => {
    answer(res, await providers.remove(userOf(req).id, String(req.params.provider)));
  }));

  return router;
}
