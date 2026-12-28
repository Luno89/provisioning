import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pageCoverage, type PageScript } from './browser-measure.js';
import type { RanRange } from './collect.js';
import { ranIn } from './live.js';
import { servedModule } from './served-module.js';
import { LOGOUT_SCRIPT } from '../../apps/backend/src/instances/services/served-scripts.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const SOURCE = 'export function Shown(): number {\n  return 1\n}\nexport const hidden = () => 2\nShown()\n';

function served(url: string, file: string): PageScript {
  const code = servedModule(SOURCE, file);
  const map = /\/\/# sourceMappingURL=(data:\S+)/.exec(code)![1]!;
  const span = (from: string, to: string) => ({ startOffset: code.indexOf(from), endOffset: code.indexOf(to, code.indexOf(from)) + to.length });
  return {
    url,
    source: code,
    sourceMapURL: map,
    functions: [
      { functionName: '', ranges: [{ startOffset: 0, endOffset: code.length, count: 1 }] },
      { functionName: 'Shown', ranges: [{ ...span('function Shown', '}'), count: 3 }] },
      { functionName: 'hidden', ranges: [{ ...span('() => 2', '2'), count: 0 }] },
    ],
  };
}

const unmappedAt = (url: string, sourceMapURL?: string): PageScript => ({ url, source: 'export {}', functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: 9, count: 1 }] }], ...(sourceMapURL ? { sourceMapURL } : {}) });

const called = (ranges: readonly RanRange[] | undefined) => (ranges ?? []).map(({ fn, count, start }) => ({ fn, count, line: start.line }));

describe('what a page ran, written as V8 coverage the coupler maps back to the frontend\'s source files', () => {
  it('names a module the frontend\'s dev server served under /src by its file in apps/frontend, with each function at its own line and count', () => {
    const page = pageCoverage([served('http://dev.localhost:5173/src/App.tsx?t=17', 'App.tsx')], ['http://dev.localhost:5173/'], CHECKOUT);
    expect(page.unmapped).toEqual([]);
    const ran = ranIn(page, CHECKOUT);
    expect(Object.keys(ran)).toEqual(['apps/frontend/src/App.tsx']);
    expect(called(ran['apps/frontend/src/App.tsx'])).toEqual([{ fn: '', count: 1, line: 1 }, { fn: 'Shown', count: 3, line: 1 }, { fn: 'hidden', count: 0, line: 4 }]);
  });

  it('names a file served from outside the frontend by its place in the checkout, whether the server runs this checkout or a pod\'s copy at /app', () => {
    const page = pageCoverage([
      served(`http://koala.localhost:5175/@fs${CHECKOUT}/packages/harness-types/src/shown.ts`, 'shown.ts'),
      served('http://dev.localhost:5173/@fs/app/packages/engine-core/src/shown.ts?v=2', 'shown.ts'),
    ], [], CHECKOUT);
    expect(Object.keys(ranIn(page, CHECKOUT)).sort()).toEqual(['packages/engine-core/src/shown.ts', 'packages/harness-types/src/shown.ts']);
  });

  it('names a file of the checkout the server sent with no map of its own, a stylesheet or a module of types alone, as run with no function claimed', () => {
    const page = pageCoverage([
      unmappedAt('http://dev.localhost:5173/src/index.css'),
      unmappedAt(`http://dev.localhost:5173/@fs${CHECKOUT}/packages/context-engine/src/compactor/compactor-types.ts`),
    ], [], CHECKOUT);
    expect(page.unmapped).toEqual([]);
    expect(ranIn(page, CHECKOUT)).toEqual({ 'apps/frontend/src/index.css': [], 'packages/context-engine/src/compactor/compactor-types.ts': [] });
  });

  it('leaves out what is not Koala\'s own code: dependencies the server bundled, their stylesheets, its own client, and scripts written into a page', () => {
    const page = pageCoverage([
      served('http://dev.localhost:5173/node_modules/.vite/deps/react.js?v=1', 'react.js'),
      unmappedAt('http://dev.localhost:5173/node_modules/.vite/deps/axios.js?v=1', 'axios.js.map'),
      unmappedAt(`http://dev.localhost:5173/@fs${CHECKOUT}/node_modules/uplot/dist/uPlot.min.css`),
      served('http://dev.localhost:5173/@vite/client', 'client.ts'),
      unmappedAt('http://dev.localhost:5173/sign-in'),
    ], ['http://dev.localhost:5173/sign-in#top'], CHECKOUT);
    expect(page.unmapped).toEqual([]);
    expect(ranIn(page, CHECKOUT)).toEqual({});
  });

  it('names a script a server sent from a file of its own by the file its map names, never by the address it was served at', () => {
    const source = "document.forms['op.logoutForm'].submit();\n";
    const map = { version: 3, sources: ['koala-checkout:///apps/backend/assets/logout.js'], names: [], mappings: 'AAAA' };
    const page = pageCoverage([{
      url: 'http://koala.localhost:5175/oidc/logout.js',
      source,
      sourceMapURL: `data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`,
      functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] }],
    }], ['http://koala.localhost:5175/oidc/session/end'], CHECKOUT);
    expect(page.unmapped).toEqual([]);
    const ran = ranIn(page, CHECKOUT);
    expect(Object.keys(ran)).toEqual(['apps/backend/assets/logout.js']);
    expect(called(ran['apps/backend/assets/logout.js'])).toEqual([{ fn: '', count: 1, line: 1 }]);
  });

  it('names root\'s own logout script, as root serves it, by its file in the checkout', () => {
    const source = LOGOUT_SCRIPT;
    const page = pageCoverage([{
      url: 'http://koala.localhost:5175/oidc/logout.js',
      source,
      sourceMapURL: /\/\/# sourceMappingURL=(data:\S+)/.exec(source)![1]!,
      functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] }],
    }], ['http://koala.localhost:5175/oidc/session/end'], CHECKOUT);
    expect(page.unmapped).toEqual([]);
    expect(called(ranIn(page, CHECKOUT)['apps/backend/assets/logout.js'])).toEqual([{ fn: '', count: 1, line: 1 }]);
  });

  it('names every script that names no file of the checkout and has no map read here, so a run with one is never taken as all a page ran', () => {
    expect(pageCoverage([
      unmappedAt('http://127.0.0.1:41234/assets/index-3f9a.js'),
      unmappedAt('http://127.0.0.1:41234/assets/chat-77c1.js', 'chat-77c1.js.map'),
    ], ['http://127.0.0.1:41234/'], CHECKOUT).unmapped).toEqual([
      'http://127.0.0.1:41234/assets/index-3f9a.js names no file of this checkout, and has no source map read here',
      'http://127.0.0.1:41234/assets/chat-77c1.js names no file of this checkout, and has no source map read here',
    ]);
  });

  it('leaves out what an app the suite deployed served from its own address, even where its path is one of Koala\'s, and still names a script from any address the suite never named', () => {
    const koalas = served('http://dev.localhost:5173/src/shell/RootLayout.tsx', 'RootLayout.tsx');
    const page = pageCoverage([
      koalas,
      unmappedAt('http://photos-1.localhost:8000/_app/immutable/chunks/a.js'),
      unmappedAt('http://photos-1.localhost:8000/src/shell/RootLayout.tsx'),
      unmappedAt('http://photos-1.localhost:8001/_app/immutable/chunks/a.js'),
      unmappedAt('http://music-1.localhost:8000/app.js'),
    ], [], CHECKOUT, new Set(['http://photos-1.localhost:8000']));
    expect(page.result.map((script) => script.url)).toEqual([koalas.url]);
    expect(page.unmapped).toEqual([
      'http://photos-1.localhost:8001/_app/immutable/chunks/a.js names no file of this checkout, and has no source map read here',
      'http://music-1.localhost:8000/app.js names no file of this checkout, and has no source map read here',
    ]);
  });
});
