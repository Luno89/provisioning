import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const bootstrap = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
const at = (text: string): number => {
  const index = bootstrap.indexOf(text);
  if (index < 0) throw new Error(`bootstrap no longer contains ${JSON.stringify(text)}`);
  return index;
};

describe('the order routes are mounted in bootstrap', () => {
  it('counts each address\'s open requests before anything else answers, once the proxy is trusted', () => {
    const limit = at('app.use(inFlightLimit());');
    expect(limit).toBeGreaterThan(at("app.set('trust proxy',"));
    expect(limit).toBeLessThan(at("tenant.post('/webhooks/gitea/:projectId'"));
    expect(limit).toBeLessThan(at('app.use(metrics.middleware());'));
    expect(limit).toBeLessThan(at("app.use('/api', ...limited);"));
    expect(limit).toBeLessThan(at('app.use(OIDC_PATH, ...limited);'));
  });

  it('reads the Gitea webhook from the raw body before the JSON parser is mounted', () => {
    expect(at("tenant.post('/webhooks/gitea/:projectId', express.raw(")).toBeLessThan(at('app.use((req, res, next) => jsonParsers['));
  });

  it('reads no JSON body before the guard has said who sent it', () => {
    expect(at('app.use((req, res, next) => jsonParsers[')).toBeGreaterThan(at("app.use('/api', auth.requireAuth);"));
    expect(bootstrap.match(/app\.use\(express\.json\(/g)).toBeNull();
  });

  it('lets each rate rule say which answers count against an address', () => {
    expect(bootstrap).toContain('requestWasSuccessful: (_req, res) => !countedAgainst(rule, res.statusCode),');
  });

  it('puts the rate limits before the guard, and the guard before every API router', () => {
    const guard = at("app.use('/api', auth.requireAuth);");
    expect(at("app.use('/api', ...limited);")).toBeLessThan(guard);
    expect(at('app.use(OIDC_PATH, ...limited);')).toBeLessThan(guard);
    expect(at('app.use(INTERACTION_PATH, sameSiteOnly);')).toBeLessThan(guard);
    const routers = [...bootstrap.matchAll(/^\s*(?:tenant|app)\.use\('\/api\/[a-z-]+'/gm)].map((match) => match.index!);
    expect(routers.length).toBeGreaterThan(0);
    expect(Math.min(...routers)).toBeGreaterThan(guard);
    const wiring = [...bootstrap.matchAll(/^\s*(?:const \{[^}]*\} = |const \w+ = )?(?:await )?wire[A-Z]\w*\(/gm)].map((match) => match.index!);
    expect(Math.min(...wiring)).toBeGreaterThan(guard);
  });

  it('serves metrics on its own token, not the session', () => {
    expect(at("app.get('/api/metrics', asyncRoute(")).toBeGreaterThan(at("app.use('/api', auth.requireAuth);"));
    expect(bootstrap).toContain('metrics.allowed(req.headers.authorization)');
  });

  it('keeps the frontend catch-all last, after every router', () => {
    const catchAll = at("app.get(/^(?!\\/api).*/, (_req, res) => res.sendFile(");
    const lastRouter = Math.max(...[...bootstrap.matchAll(/^\s*(?:tenant|app)\.use\('\/api\//gm)].map((match) => match.index!));
    expect(catchAll).toBeGreaterThan(lastRouter);
  });

  it('answers every error a route throws through the error responder, mounted after everything else', () => {
    const responder = at('app.use(errorResponder);');
    expect(responder).toBeGreaterThan(at("app.get(/^(?!\\/api).*/, (_req, res) => res.sendFile("));
    expect(bootstrap.lastIndexOf('app.use(')).toBe(responder);
  });
});

describe('an app that cannot be placed again as the backend starts', () => {
  it('can be told to its owner before any app is placed again', () => {
    expect(at('onNotPlaced: notPlacedApps.notPlaced,')).toBeLessThan(at('notPlacedApps.keepIn(workFailures);'));
    expect(at('notPlacedApps.keepIn(workFailures);')).toBeLessThan(at('appExposureService.syncExposedApps()'));
  });
});

describe('a backend that cannot start', () => {
  it('exits, so whatever runs it starts it again, rather than staying up without serving', () => {
    const start = bootstrap.slice(at('bootstrap().catch('));
    expect(start).toMatch(/^bootstrap\(\)\.catch\(\(err\) => \{[\s\S]*?process\.exit\(1\);\s*\}\);/);
  });
});
