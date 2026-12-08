import { describe, expect, it } from 'vitest';
import { readinessVerdict } from './readiness.js';

const unready = (waitingOn: unknown[]) => JSON.stringify({ ready: false, waitingOn, off: [] });

describe('readinessVerdict: what a server\'s answer about its readiness says to someone waiting on it', () => {
  it('is ready only when the server says so', () => {
    expect(readinessVerdict(200, JSON.stringify({ ready: true }))).toEqual({ state: 'ready' });
    expect(readinessVerdict(200, '<html>sign in</html>')).toEqual({ state: 'hopeless', reason: 'it answered 200, which says nothing of whether it is ready: <html>sign in</html>' });
  });

  it('waits while the server, asked by a stranger, says only that it is not ready', () => {
    expect(readinessVerdict(503, JSON.stringify({ ready: false }))).toEqual({ state: 'waiting', on: 'it says it is not ready yet' });
  });

  it('waits on what the server says it waits on', () => {
    expect(readinessVerdict(503, unready([
      { dependency: 'temporal', name: 'Temporal', state: 'unchecked' },
      { dependency: 'cluster', name: 'this Koala\'s own cluster (Kubernetes)', state: 'down', since: '2026-12-07T19:34:53.000Z' },
    ]))).toEqual({ state: 'waiting', on: 'Temporal, not checked yet; this Koala\'s own cluster (Kubernetes), down since 2026-12-07T19:34:53.000Z' });
  });

  it('ends the wait on a dependency the server will not retry', () => {
    expect(readinessVerdict(503, unready([{ dependency: 'cluster', name: 'this Koala\'s own cluster (Kubernetes)', state: 'refused', since: '2026-12-07T19:34:53.000Z' }])))
      .toEqual({ state: 'hopeless', reason: 'it will not retry this Koala\'s own cluster (Kubernetes), refused since 2026-12-07T19:34:53.000Z' });
  });

  it('waits while what stands in front of the server says it is not there yet, and ends on an answer that is no readiness', () => {
    expect(readinessVerdict(502, 'Bad Gateway')).toEqual({ state: 'waiting', on: 'it answered 502: Bad Gateway' });
    expect(readinessVerdict(503, 'Service Unavailable')).toEqual({ state: 'waiting', on: 'it answered 503: Service Unavailable' });
    expect(readinessVerdict(401, '{"error":"Unauthorized: Session missing"}').state).toBe('hopeless');
    expect(readinessVerdict(404, 'Cannot GET /api/ready').state).toBe('hopeless');
  });
});
