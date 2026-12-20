import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { onLoopback } from '../lib/loopback.js';
import { until, waiting } from '../lib/until.js';
import { measurePage } from './browser-measure.js';

const aPlace = freshPlaces('browser-measure-');
const UNREADABLE_MAP = `data:application/json;base64,${Buffer.from('not a source map').toString('base64')}`;

function site(): Server {
  return createServer((request, response) => {
    if (request.url === '/src/Home.tsx') {
      response.setHeader('content-type', 'text/javascript');
      response.end(`document.title = 'home'\n//# sourceMappingURL=${UNREADABLE_MAP}\n`);
      return;
    }
    response.setHeader('content-type', 'text/html');
    if (request.url === '/next') {
      response.end('<html><body><p>arrived</p><script>document.title = \'next\'</script></body></html>');
      return;
    }
    response.end('<html><body><a href="/next">next</a><script type="module" src="/src/Home.tsx"></script></body></html>');
  });
}

describe('measuring what a page ran never holds the page', () => {
  it('lets the page leave when what it ran cannot be taken, and fails the proof naming why', async () => {
    const root = aPlace();
    const server = site();
    const port = await onLoopback(server);
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      context.setDefaultTimeout(0);
      context.setDefaultNavigationTimeout(0);
      const page = await context.newPage();
      const watcher = await context.newCDPSession(page);
      let held = false;
      watcher.on('Debugger.paused', () => { held = true; });
      watcher.on('Debugger.resumed', () => { held = false; });
      await watcher.send('Debugger.enable');
      const measured = await measurePage(context, page, join(root, 'live'), root);
      await page.goto(`http://127.0.0.1:${port}/`);
      await until('the page to run its module', async () => (await page.title() === 'home' ? true : waiting(`the title is ${await page.title()}`)));
      await page.evaluate('setTimeout(() => document.querySelector(\'a\').click())');

      const arrived = await until('the page to arrive at the next one', async () => (page.url().endsWith('/next') && await page.title() === 'next' ? page.url() : waiting(`the page is at ${page.url()}`)), async () => {
        if (measured.problems.length === 0 || !held) return undefined;
        await watcher.send('Runtime.evaluate', { expression: '0' });
        return held ? `the measuring holds the page paused after: ${measured.problems.join('; ')}` : undefined;
      });

      expect(arrived).toBe(`http://127.0.0.1:${port}/next`);
      await expect(measured.end()).rejects.toThrow(/what the page ran could not all be taken: .*JSON/);
    } finally {
      await browser.close();
      server.close();
    }
  });
});
