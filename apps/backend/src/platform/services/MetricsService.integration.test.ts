import { describe, expect, it } from 'vitest';
import express, { Router } from 'express';
import { MetricsService, routeOf } from './MetricsService.js';

async function served(app: express.Express, use: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((listening) => server.once('listening', listening));
  try {
    await use(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    server.close();
  }
}

describe('metrics about Koala itself', () => {
  it('groups request paths by route, not by id or token', () => {
    expect(routeOf('/api/projects/3fa85f64-5717-4562-b3fc-2c963f66afa6/releases/abc/files')).toBe('/api/projects/:id/releases');
    expect(routeOf('/api/hub/projects/0123456789abcdef01234567/board')).toBe('/api/hub/projects/:id');
    expect(routeOf('/api/share/aGVsbG8td29ybGQtaGVsbG8td29ybGQtMTIzNDU2Nzg')).toBe('/api/share/:token');
    expect(routeOf('/api/auth/login')).toBe('/api/auth/login');
  });

  it('serves its text only to the bearer of the metrics token, and counts failed work by kind', async () => {
    const metrics = new MetricsService({ token: 'secret', role: 'instance' });
    expect(metrics.allowed('Bearer secret')).toBe(true);
    expect(metrics.allowed('Bearer other')).toBe(false);
    expect(new MetricsService({ role: 'instance' }).allowed('Bearer anything')).toBe(false);
    metrics.failed('chat');
    metrics.failed('chat');
    const text = await metrics.text();
    expect(text).toContain('koala_work_failures_total{kind="chat",role="instance"} 2');
    expect(text).toContain('process_cpu_user_seconds_total');
  });

  it('names a request by its whole path, even when a nested router answered it', async () => {
    const metrics = new MetricsService({ token: 'secret', role: 'instance' });
    const app = express();
    app.use(metrics.middleware());
    const inner = Router();
    inner.post('/runs', async (_req, res) => { await Promise.resolve(); res.json({ ok: true }); });
    app.use('/api/evals/level2', inner);
    await served(app, async (base) => {
      const answer = await fetch(`${base}/api/evals/level2/runs?x=1`, { method: 'POST' });
      expect(answer.status).toBe(200);
      await new Promise<void>((done) => setImmediate(done));
      const text = await metrics.text();
      expect(text).toContain('route="/api/evals/level2/runs"');
      expect(text).not.toContain('route="/runs"');
    });
  });

  it('names a request by the route that matched it, ids in mounted paths included, and every path no route matched by one name', async () => {
    const metrics = new MetricsService({ token: 'secret', role: 'root' });
    const app = express();
    app.use(metrics.middleware());
    const interaction = Router({ mergeParams: true });
    interaction.post('/login', (_req, res) => { res.status(410).json({ error: 'gone' }); });
    const oidc = Router();
    oidc.use('/interaction/:uid', interaction);
    app.use('/oidc', oidc);
    const things = Router();
    things.get('/:id', (req, _res, next) => { next(Object.assign(new Error(`no ${String(req.params.id)}`), { status: 404 })); });
    app.use('/api/things', things);
    app.use('/api', (_req, res) => { res.status(401).json({ error: 'Session missing' }); });
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(err.status ?? 500).json({ error: err.message }); });
    await served(app, async (base) => {
      const strangers = ['wp-admin-x1', 'cgi-bin/zz9', 'api/nothing-here-q7'];
      for (const path of strangers) await fetch(`${base}/${path}`);
      for (const uid of ['uidaaaa', 'uidbbbb']) expect((await fetch(`${base}/oidc/interaction/${uid}/login`, { method: 'POST' })).status).toBe(410);
      for (const id of ['first', 'second']) expect((await fetch(`${base}/api/things/${id}`)).status).toBe(404);
      await new Promise<void>((done) => setImmediate(done));
      const routes = [...(await metrics.text()).matchAll(/koala_http_request_seconds_count\{[^}]*route="([^"]*)"/g)].map((found) => found[1]);
      expect(new Set(routes)).toEqual(new Set(['unmatched', '/oidc/interaction/:uid/login', '/api/things/:id']));
    });
  });

  it('serves gauges and counters over HTTP as text a Prometheus scraper reads', async () => {
    const metrics = new MetricsService({ token: 'secret', role: 'root' });
    metrics.gauge('koala_things', 'How many things', ['kind']).set({ kind: 'a' }, 3);
    expect(metrics.gauge('koala_things', 'ignored')).toBe(metrics.gauge('koala_things', 'again'));
    metrics.failed('chat');
    const app = express();
    app.get('/metrics', async (req, res) => {
      if (!metrics.allowed(req.headers.authorization)) { res.status(401).end(); return; }
      res.type(metrics.contentType).send(await metrics.text());
    });
    await served(app, async (base) => {
      expect((await fetch(`${base}/metrics`)).status).toBe(401);
      const scraped = await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer secret' } });
      expect(scraped.status).toBe(200);
      expect(scraped.headers.get('content-type')).toMatch(/^text\/plain.*version=0\.0\.4/);
      const text = await scraped.text();
      expect(text).toContain('# HELP koala_things How many things');
      expect(text).toContain('# TYPE koala_things gauge');
      expect(text).toContain('koala_things{kind="a",role="root"} 3');
      expect(text).toContain('koala_work_failures_total{kind="chat",role="root"} 1');
    });
  });
});
