import { describe, expect, it } from 'vitest';
import { http, HttpResponse, interceptHttp } from './http.js';

const server = interceptHttp(http.get('https://api.example.test/things/:id', ({ params }) => HttpResponse.json({ id: params.id })));

describe('answering a test\'s HTTP through msw', () => {
  it('answers fetch through msw without opening a connection', async () => {
    expect(await (await fetch('https://api.example.test/things/7')).json()).toEqual({ id: '7' });
  });

  it('fails a request no handler expects, even to an address that answers', async () => {
    const error = await fetch('http://127.0.0.1:8099/').catch((err: Error) => err);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error & { cause?: unknown }).cause ?? error)).toMatch(/unhandled|no handler|MSW/i);
    server.resetHandlers();
  });
});
