vi.mock('@koala/engine-core/telemetry', async (actual) => ({ ...(await actual<object>()), failedHere: vi.fn() }));
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { DependencyDownError } from '../lib/dependencies.js';
import { WorkStopped } from '@koala/engine-core/work-for';
import { asyncRoute, errorResponder, UNEXPECTED_FAILURE } from './async-route.js';

function answered() {
  const res = mock<Response>();
  (res as { headersSent: boolean }).headersSent = false;
  res.status.mockReturnValue(res);
  return res;
}

describe('what a route answers when it fails', () => {
  it('answers a dependency that is down with 503, naming it, since when and why', () => {
    const res = answered();
    errorResponder(new DependencyDownError('gitea', '2026-11-08T10:02:00.000Z', 'it refused the connection (ECONNREFUSED)'), mock<Request>(), res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Gitea isn\'t answering since 10:02 UTC: it refused the connection (ECONNREFUSED)',
      dependency: 'gitea',
      since: '2026-11-08T10:02:00.000Z',
      reason: 'it refused the connection (ECONNREFUSED)',
    });
  });

  it('answers work refused because its project is being deleted with 409, in the words the person reads', () => {
    const res = answered();
    errorResponder(new WorkStopped({ kind: 'project', id: 'p1' }), mock<Request>(), res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: 'this project is being deleted' });
  });

  it('answers a failure that carries a status below 500 with that status and its message', () => {
    const res = answered();
    errorResponder(Object.assign(new Error('not yours'), { status: 404 }), mock<Request>(), res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: 'not yours' });
  });

  it('answers a stranger an unexpected failure with a fixed sentence and an id, and logs the failure under that id', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [failure, status] of [[new Error('mongodb://admin:hunter2@db refused'), 500], [Object.assign(new Error('twilio said 21211 for +15550001'), { status: 502 }), 502]] as const) {
      logged.mockClear();
      const res = answered();
      errorResponder(failure, { method: 'POST', originalUrl: '/api/auth/register' } as Request, res, vi.fn());
      expect(res.status).toHaveBeenCalledWith(status);
      const answer = res.json.mock.calls[0]![0] as { error: string; errorId: string };
      expect(answer).toEqual({ error: UNEXPECTED_FAILURE, errorId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string });
      expect(JSON.stringify(answer)).not.toContain(failure.message);
      const line = logged.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expect(line).toContain(answer.errorId);
      expect(line).toContain(failure.message);
    }
    logged.mockRestore();
  });

  it('answers a signed-in person an unexpected failure with its message and the id it is logged under', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = answered();
    const req = mock<Request>({ method: 'GET', originalUrl: '/api/projects' });
    (req as unknown as { user: { id: string } }).user = { id: 'ann' };
    errorResponder(new Error('broke'), req, res, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    const answer = res.json.mock.calls[0]![0] as { error: string; errorId: string };
    expect(answer.error).toBe('broke');
    expect(logged.mock.calls.flat().map(String).join(' ')).toContain(answer.errorId);
    logged.mockRestore();
  });

  it('hands a failure on when the answer already started, and an async handler\'s rejection to the next handler', async () => {
    const res = answered();
    (res as { headersSent: boolean }).headersSent = true;
    const next = vi.fn<NextFunction>();
    const failure = new Error('late');
    errorResponder(failure, mock<Request>(), res, next as unknown as NextFunction);
    expect(next).toHaveBeenCalledWith(failure);
    const passed = vi.fn<NextFunction>();
    asyncRoute(async () => { throw failure; })(mock<Request>(), answered(), passed as unknown as NextFunction);
    await vi.waitFor(() => expect(passed).toHaveBeenCalledWith(failure));
  });
});

describe('a request that throws, on its span', () => {
  it('says where it threw', async () => {
    const { failedHere } = await import('@koala/engine-core/telemetry');
    vi.mocked(failedHere).mockClear();
    const err = new Error('it broke');
    const res = { headersSent: false, status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Parameters<typeof errorResponder>[2];
    errorResponder(err, {} as Parameters<typeof errorResponder>[1], res, vi.fn());
    expect(failedHere).toHaveBeenCalledWith(err);
  });
});
