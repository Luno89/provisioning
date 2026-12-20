import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { EVIDENCE_VARIABLE } from './failure-evidence.js';
import { freshPlaces } from './fresh-places.js';
import { onLoopback } from './loopback.js';
import { until, waiting } from './until.js';
import { reached, seen, watched, type Watched } from './watched-page.js';

const aPlace = freshPlaces('watched-page-');

const SETTINGS = ['NO WRINKLES', 'Platform Operations', 'Koala', 'Project settings', 'Members', 'Only the owner changes who is on this project'];

function site(): Server {
  return createServer((request, response) => {
    if (request.url === '/api/auth/me') {
      response.statusCode = 401;
      response.end();
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end(`<html><body>${SETTINGS.map((line) => `<p>${line}</p>`).join('')}<script>console.log('settings drawn'); fetch('/api/auth/me');</script></body></html>`);
  });
}

const endsOnSecondLook = (): (() => Promise<string | undefined>) => {
  let asked = 0;
  return async () => {
    asked += 1;
    return asked > 1 ? 'the test has seen what it waited for' : undefined;
  };
};

async function onSettings(browser: Browser, root: string, port: number): Promise<Watched> {
  const watching = await watched(await browser.newContext(), { [EVIDENCE_VARIABLE]: root });
  const signedOut = watching.page.waitForResponse((response) => response.url().endsWith('/api/auth/me'), { timeout: 0 });
  await watching.page.goto(`http://127.0.0.1:${port}/#/projects/project/p1/settings`);
  await signedOut;
  return watching;
}

async function keptFor(watching: Watched, said: string[], what: string, root: string, port: number): Promise<Record<string, unknown>> {
  await Promise.all(watching.pages?.taken ?? []);
  const line = said.find((one) => one.startsWith(`    still waiting for ${what} (`));
  const named = /its page: (\S+\/page\.png), (\S+\/text\.txt), (\S+\/state\.json)$/.exec(line ?? '');
  expect(named, said.join('\n')).not.toBeNull();
  const [, picture, text, state] = named!;
  expect(picture!.startsWith(root)).toBe(true);
  expect(readFileSync(picture!).subarray(1, 4).toString()).toBe('PNG');
  expect(readFileSync(text!, 'utf8').split('\n').filter(Boolean)).toEqual(SETTINGS);
  const kept = JSON.parse(readFileSync(state!, 'utf8')) as Record<string, unknown>;
  expect(kept).toMatchObject({ url: `http://127.0.0.1:${port}/#/projects/project/p1/settings`, readyState: 'complete', waitingFor: what });
  return kept;
}

describe('a wait on what a browser shows keeps the page each time why it waits changes', () => {
  const said: string[] = [];

  async function opened(): Promise<{ root: string; port: number; server: Server; browser: Browser }> {
    said.splice(0);
    vi.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); });
    const server = site();
    const port = await onLoopback(server);
    return { root: aPlace(), port, server, browser: await chromium.launch() };
  }

  async function closed(server: Server, browser: Browser): Promise<void> {
    vi.restoreAllMocks();
    await browser.close();
    server.close();
  }

  it('names where it kept the page\'s picture, its whole text and its state, and the files hold them', async () => {
    const { root, port, server, browser } = await opened();
    try {
      const watching = await onSettings(browser, root, port);
      await expect(seen(watching, 'People\'s address box', watching.page.getByLabel('Email address to invite'), endsOnSecondLook()))
        .rejects.toThrow('People\'s address box: the test has seen what it waited for');
      const kept = await keptFor(watching, said, 'People\'s address box', root, port);
      expect(kept.console).toContain('log: settings drawn');
      expect(kept.responses).toContain('401 GET /api/auth/me');
    } finally {
      await closed(server, browser);
    }
  });

  it('keeps and says what a page paused in its debugger shows, without the wait hanging on it', async () => {
    const { root, port, server, browser } = await opened();
    try {
      const watching = await onSettings(browser, root, port);
      const debuggerSession = await watching.page.context().newCDPSession(watching.page);
      let paused = false;
      debuggerSession.on('Debugger.paused', () => { paused = true; });
      await debuggerSession.send('Debugger.enable');
      await watching.page.evaluate('setTimeout(() => { debugger; })');
      await until('the page to pause in its debugger', async () => (paused ? true : waiting('the page runs')));
      await expect(reached(watching, 'the next page', (url) => url.pathname === '/next', endsOnSecondLook()))
        .rejects.toThrow('the next page: the test has seen what it waited for');
      await keptFor(watching, said, 'the next page', root, port);
      expect(said.some((line) => line.includes('says: NO WRINKLES · Platform Operations · Koala'))).toBe(true);
    } finally {
      await closed(server, browser);
    }
  });
});
