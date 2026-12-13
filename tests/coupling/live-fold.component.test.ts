import { createServer, type Server } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { measurePage } from './browser-measure.js';
import type { Graph } from './graph.js';
import { afterMeasuredSuite, cmdlineOf, sample } from './live.js';
import { stagedIn } from './proof-store.js';
import { blobHash, foldRuns } from './proofs.js';
import { servedModule } from './served-module.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const HOOK = join(CHECKOUT, 'tests', 'coupling', 'live-hook.mjs');
const LOCK = JSON.stringify({ packages: {} });
const PINS = JSON.stringify({ components: [] });
const NO_GRAPH: Graph = { units: {}, edges: [], unresolved: [], unmatched: [], records: [] };
const aPlace = freshPlaces('live-fold-');

const FILES: Record<string, string> = {
  'apps/frontend/src/Home.tsx': 'export function goAway(): void {\n  document.querySelector(\'a\')!.click()\n}\ndocument.title = \'home\'\n',
  'apps/frontend/src/Away.tsx': 'export function arrived(): string {\n  return \'away\'\n}\ndocument.title = arrived()\n',
  'apps/frontend/src/Never.tsx': 'export const never = (): number => 1\n',
  'apps/backend/src/index.ts': [
    'import { createServer, type IncomingMessage, type ServerResponse } from \'node:http\'',
    'export function serve(_request: IncomingMessage, response: ServerResponse): void {',
    '  response.end(\'served\')',
    '}',
    'const server = createServer(serve).listen(0, \'127.0.0.1\', () => {',
    '  process.stdout.write(`ready ${(server.address() as { port: number }).port}\\n`)',
    '})',
    '',
  ].join('\n'),
};

function frontend(root: string, file: string, next: string): Promise<{ server: Server; port: number }> {
  const module = servedModule(readFileSync(join(root, 'apps/frontend/src', file), 'utf8'), file);
  const server = createServer((request, response) => {
    if (request.url?.startsWith(`/src/${file}`)) {
      response.setHeader('content-type', 'text/javascript');
      response.end(module);
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end(`<html><body><a href="${next}">next</a><script type="module" src="/src/${file}"></script></body></html>`);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({ server, port: (server.address() as { port: number }).port })));
}

describe('a measured live suite\'s proof, from a real browser page and a real Koala process', () => {
  it('names every frontend file the page ran, across a navigation to another site, beside the files the process ran', async () => {
    const root = aPlace();
    for (const [file, text] of Object.entries(FILES)) {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    const dir = join(root, 'live');
    mkdirSync(join(dir, 'raw'), { recursive: true });
    let ready!: (port: number) => void;
    const isReady = new Promise<number>((done) => { ready = done; });
    const koala = here.start({
      command: process.execPath,
      args: ['--enable-source-maps', '--import', 'tsx', '--import', HOOK, join(root, 'apps/backend/src/index.ts')],
      cwd: CHECKOUT,
      env: { NODE_V8_COVERAGE: join(dir, 'raw'), COUPLING_LIVE_DIR: dir },
    }, { heard: { stdout: (text) => { const port = /ready (\d+)/.exec(text)?.[1]; if (port) ready(Number(port)); } } });
    const away = await frontend(root, 'Away.tsx', 'about:blank');
    const home = await frontend(root, 'Home.tsx', `http://away.localhost:${away.port}/`);
    const browser = await chromium.launch();
    try {
      const port = await Promise.race([isReady, koala.ended.then((ended): never => { throw new Error(`the Koala process ended before it was ready: ${ended.stderr}`); })]);
      await sample(undefined, dir, cmdlineOf);
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('served');
      const context = await browser.newContext();
      const page = await context.newPage();
      const measured = await measurePage(context, page, dir);
      await page.goto(`http://home.localhost:${home.port}/`);
      await page.waitForFunction('document.title === "home"');
      await page.click('a');
      await page.waitForURL(`http://away.localhost:${away.port}/`);
      await page.waitForFunction('document.title === "away"');
      await measured.end();

      const said = await afterMeasuredSuite('tests/v1-live.ts', true, { dir, root, read: cmdlineOf, staged: join(root, 'staged'), lock: LOCK, pins: PINS, at: '2026-12-13T12:00:00.000Z' });
      expect(said).toContain('tests/v1-live.ts');
      const now = Object.fromEntries(Object.keys(FILES).map((file) => [file, blobHash(readFileSync(join(root, file)))]));
      const proofs = foldRuns(NO_GRAPH, stagedIn(join(root, 'staged')).runs, now);
      const suite = proofs.find((proof) => proof.test === 'tests/v1-live.ts');
      expect(Object.keys(suite?.ran ?? {}).sort()).toEqual(['apps/backend/src/index.ts', 'apps/frontend/src/Away.tsx', 'apps/frontend/src/Home.tsx']);
      expect(suite?.passed).toBe(true);
    } finally {
      await browser.close();
      koala.stop();
      home.server.close();
      away.server.close();
    }
  });
});
