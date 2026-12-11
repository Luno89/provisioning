import type { Request, Response } from 'express';

export function fakeCall(headers: Record<string, string> = {}) {
  let statusCode = 0;
  let body: unknown;
  let nexted = false;
  const req = { headers, path: '/anything', user: undefined } as unknown as Request;
  const res = {
    status(code: number) { statusCode = code; return this; },
    json(payload: unknown) { body = payload; return this; },
  } as unknown as Response;
  return {
    req, res,
    next: () => { nexted = true; },
    result: () => ({ statusCode, body, nexted, user: (req as unknown as { user: unknown }).user }),
  };
}
