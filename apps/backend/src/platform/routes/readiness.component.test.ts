import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DependencyStates } from '../services/DependencyStates.js';
import { MetricsService } from '../services/MetricsService.js';
import { readinessRouter } from './readiness.js';

const servers: Array<{ close(done: () => void): void }> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

const OPERATOR = 'operator-cookie';
const METRICS_TOKEN = 'root-metrics-token';
const metrics = new MetricsService({ token: METRICS_TOKEN, role: 'root' });
const DOWN_SINCE = new Date('2026-12-08T12:00:00.000Z');

async function served(states: DependencyStates, off = {}): Promise<string> {
  const app = express();
  const askedBy = async (req: express.Request) => (req.headers.cookie === OPERATOR ? 'operator' as const : req.headers.cookie ? 'someone' as const : 'nobody' as const);
  app.use('/api/ready', readinessRouter({ readiness: () => states.readiness(off), askedBy, metrics }));
  const server = await new Promise<ReturnType<typeof app.listen>>((done) => { const made = app.listen(0, '127.0.0.1', () => done(made)); });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ready`;
}

const asked = async (url: string, cookie?: string, authorization?: string) => {
  const answer = await fetch(url, { headers: { ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}) } });
  return { status: answer.status, body: await answer.json() as unknown, cache: answer.headers.get('cache-control') };
};

describe('GET /api/ready on root', () => {
  it('is 503 while a dependency it needs has not been measured, and 200 once it answered its check', async () => {
    let answer: () => void = () => undefined;
    const states = new DependencyStates({ process: 'backend', described: ['mongo', 'temporal', 'cluster'], log: () => undefined });
    states.checkWith('mongo', async () => undefined);
    states.checkWith('temporal', async () => undefined);
    states.checkWith('cluster', () => new Promise<void>((done) => { answer = done; }));
    const url = await served(states);
    const started = states.start();
    expect(await asked(url)).toEqual({ status: 503, body: { ready: false }, cache: 'no-store' });
    expect((await asked(`${url}/detail`, OPERATOR)).body).toEqual({ ready: false, off: [], waitingOn: [{ dependency: 'cluster', name: 'this Koala\'s own cluster (Kubernetes)', state: 'unchecked' }] });
    answer();
    await started;
    expect(await asked(url)).toEqual({ status: 200, body: { ready: true }, cache: 'no-store' });
    states.stop();
  });

  it('tells a stranger only whether it is ready, and its operator or root\'s own METRICS_TOKEN what it waits on and what is off, with why', async () => {
    const states = new DependencyStates({ process: 'backend', described: ['mongo', 'temporal'], now: () => DOWN_SINCE, log: () => undefined });
    states.checkWith('mongo', async () => undefined);
    states.checkWith('temporal', async () => { throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:7233'), { code: 'ECONNREFUSED' }); });
    await states.start();
    const url = await served(states, { cluster: 'POOL_KUBECONFIG is not set, so root reaches no cluster of its own' });
    const stranger = await asked(url);
    expect(stranger).toEqual({ status: 503, body: { ready: false }, cache: 'no-store' });
    expect((await asked(`${url}/detail`)).status).toBe(401);
    expect((await asked(`${url}/detail`, undefined, 'Bearer not-the-token')).status).toBe(401);
    expect((await asked(url, undefined, `Bearer ${METRICS_TOKEN}`)).body).toEqual({ ready: false });
    expect((await asked(`${url}/detail`, 'someone-else')).status).toBe(403);
    const byToken = await asked(`${url}/detail`, undefined, `Bearer ${METRICS_TOKEN}`);
    expect([byToken.status, (byToken.body as { waitingOn: unknown[] }).waitingOn]).toEqual([503, [{ dependency: 'temporal', name: 'Temporal', state: 'down', since: DOWN_SINCE.toISOString() }]]);
    const operator = await asked(`${url}/detail`, OPERATOR);
    expect(operator.status).toBe(503);
    expect(operator.body).toEqual({
      ready: false,
      waitingOn: [{ dependency: 'temporal', name: 'Temporal', state: 'down', since: DOWN_SINCE.toISOString() }],
      off: [{ dependency: 'cluster', name: 'this Koala\'s own cluster (Kubernetes)', reason: 'POOL_KUBECONFIG is not set, so root reaches no cluster of its own' }],
    });
    states.stop();
  });
});
