import { describe, expect, it, vi } from 'vitest';
import type { Locator, Page } from '@playwright/test';
import { type PageReader, type Watched, reached, refusedBy, seen, sessionOver } from './watched-page.js';

const pageAt = (at: () => string, closed = () => false): Page => ({ url: at, isClosed: closed }) as unknown as Page;
const reading = (says = ''): PageReader => ({ send: async () => ({ result: { type: 'object', value: { readyState: 'complete', text: says } } }) }) as unknown as PageReader;
async function withFakeTimers<T>(waited: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const ended = waited();
    await vi.runAllTimersAsync();
    return await ended;
  } finally {
    vi.useRealTimers();
  }
}

const shown = (visible: () => boolean): Locator => { const one = { isVisible: async () => visible() } as unknown as Locator; return { first: () => one } as unknown as Locator; };

describe('a wait on what a browser shows', () => {
  it('ends the moment the thing is on the page', async () => {
    let looks = 0;
    const watching: Watched = { page: pageAt(() => 'http://koala.test/#/chat'), problems: [], unanswered: new Set(), reader: reading() };
    await withFakeTimers(() => seen(watching, 'the answer', shown(() => { looks += 1; return looks > 1; })));
    expect(looks).toBe(2);
  });

  it('ends at once with why when the page reports a problem, closes, or the caller names a state it can never come back from', async () => {
    const hidden = shown(() => false);
    await expect(seen({ page: pageAt(() => 'http://koala.test/'), problems: ['500 GET /api/me'], unanswered: new Set(), reader: reading() }, 'the answer', hidden)).rejects.toThrow('the answer: the page reported 500 GET /api/me');
    await expect(seen({ page: pageAt(() => 'http://koala.test/', () => true), problems: [], unanswered: new Set(), reader: reading() }, 'the answer', hidden)).rejects.toThrow('the answer: the page closed');
    await expect(seen({ page: pageAt(() => 'http://koala.test/'), problems: [], unanswered: new Set(), reader: reading() }, 'the answer', hidden, async () => 'the instance stopped')).rejects.toThrow('the answer: the instance stopped');
  });

  it('says, while it waits, where the page is and what it shows', async () => {
    const said: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    try {
      let at = 'http://root.test/#/';
      const watching: Watched = { page: pageAt(() => at), problems: [], unanswered: new Set(), reader: reading('\nKoala\n\n  Your instance is not answering  \nRoot has not reached it since today.\nSign out') };
      let looks = 0;
      await withFakeTimers(() => reached(watching, 'the owner\'s Koala', (url) => url.origin === 'http://koala.test', async () => { looks += 1; if (looks > 3) at = 'http://koala.test/'; return undefined; }));
    } finally {
      log.mockRestore();
    }
    expect(said).toContain('    still waiting for the owner\'s Koala (the page is at http://root.test/#/ and says: Koala · Your instance is not answering · Root has not reached it since today.); its page is not kept: this run was not started through tests/lib/run-live.ts, which keeps it');
  });

  it('says where the page is without what its address carries to sign someone out, as a sign-out page once printed', async () => {
    const said: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    try {
      let at = 'http://root.test/oidc/session/end?id_token_hint=made-up-value-0123456789';
      const watching: Watched = { page: pageAt(() => at), problems: [], unanswered: new Set(), reader: reading() };
      let looks = 0;
      await withFakeTimers(() => reached(watching, 'root signed out', (url) => url.pathname === '/', async () => { looks += 1; if (looks > 3) at = 'http://root.test/'; return undefined; }));
    } finally {
      log.mockRestore();
    }
    expect(said.some((line) => line.includes('the page is at http://root.test/oidc/session/end?id_token_hint=<hidden> and shows no text'))).toBe(true);
    expect(said.join('\n')).not.toContain('made-up-value');
  });

  it('follows the page to an address, and ends with why on a state it can never come back from', async () => {
    let at = 'http://instance.test/#/chat';
    const watching: Watched = { page: pageAt(() => at), problems: [], unanswered: new Set(), reader: reading() };
    const going = await withFakeTimers(() => reached(watching, 'root', (url) => url.origin === 'http://root.test', async () => { at = 'http://root.test/oidc/session/end'; return undefined; }));
    expect(going.origin).toBe('http://root.test');
    await expect(reached({ page: pageAt(() => 'http://instance.test/#/chat'), problems: [], unanswered: new Set(), reader: reading() }, 'root', (url) => url.origin === 'http://root.test', async () => 'the browser is back on the instance, signed in')).rejects.toThrow('root: the browser is back on the instance, signed in');
  });
});

describe('what a page refuses', () => {
  const alerting = (text: string | undefined): Page => {
    const alert = { isVisible: async () => text !== undefined, innerText: async () => text ?? '' };
    return { getByRole: () => ({ first: () => alert }) } as unknown as Page;
  };

  it('is what its alert says, with each request the browser lost and why', async () => {
    const responses = ['404 GET /api/icon', 'failed DELETE /api/projects/p1/people/u1: net::ERR_NETWORK_CHANGED'];
    expect(await refusedBy({ page: alerting('Network Error'), problems: [], unanswered: new Set(), reader: reading(), recent: { console: [], responses } }))
      .toBe('the page says no: Network Error (failed DELETE /api/projects/p1/people/u1: net::ERR_NETWORK_CHANGED)');
  });

  it('is the alert alone when no request was lost, and nothing without an alert', async () => {
    expect(await refusedBy({ page: alerting('That email is taken.'), problems: [], unanswered: new Set(), reader: reading(), recent: { console: [], responses: ['409 POST /api/people'] } })).toBe('the page says no: That email is taken.');
    expect(await refusedBy({ page: alerting(undefined), problems: [], unanswered: new Set(), reader: reading() })).toBeUndefined();
  });
});

describe('a tab whose session was ended while it was open', () => {
  const tab = (problems: string[]) => {
    const went: string[] = [];
    return { went, watching: { page: { goto: async (url: string) => { went.push(url); } }, problems } as unknown as Watched };
  };

  it('is left, and what it was refused is not held against what its person does next', async () => {
    const { went, watching } = tab([
      '401 GET /_app/version.json',
      'console: TypeError: Failed to fetch dynamically imported module: http://photos.localhost:8000/_app/immutable/nodes/72.js',
      "console: WebSocket connection to 'ws://photos.localhost:8000/api/socket.io/' failed: Error during WebSocket handshake: Unexpected response code: 401",
    ]);
    await sessionOver(watching, 'their Immich session');
    expect(went).toEqual(['about:blank']);
    expect(watching.problems).toEqual([]);
  });

  it('takes a script the app refused them as the refusal it is, and one it served badly as the fault it is', async () => {
    const said = (script: string) => `console: Refused to execute script from 'http://shop.localhost:8000${script}' because its MIME type ('text/plain') is not executable, and strict MIME type checking is enabled.`;
    const leaving = (problems: string[]): Watched => ({ page: { goto: async () => null } as unknown as Page, problems, unanswered: new Set(), reader: reading() });
    const refused = leaving(['401 GET /web/assets/emoji.min.js', said('/web/assets/emoji.min.js')]);
    await sessionOver(refused, 'their session');
    expect(refused.problems).toEqual([]);
    await expect(sessionOver(leaving(['401 GET /web/assets/emoji.min.js', said('/web/assets/web.min.js')]), 'their session')).rejects.toThrow('the page reported more than being refused once their session ended');
  });

  it('still fails for anything but a refusal', async () => {
    for (const problem of ['500 GET /api/albums', '403 GET /api/albums', 'uncaught: x is not a function', "console: WebSocket connection to 'ws://a/' failed: Error during WebSocket handshake: Unexpected response code: 502"]) {
      const { watching } = tab(['401 GET /api/albums', problem]);
      await expect(sessionOver(watching, 'their Immich session'), problem).rejects.toThrow('the page reported more than being refused once their Immich session ended');
      expect(watching.problems).toContain(problem);
    }
  });
});
