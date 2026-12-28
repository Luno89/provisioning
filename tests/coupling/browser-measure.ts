import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SourceMapInput } from '@jridgewell/trace-mapping';
import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { ROOT } from './artifacts.js';
import { browserFolder, fileOfScript, kept, LIVE, type RawCoverage } from './live.js';
import type { V8Function } from './mapped.js';

const LEAVING = 'beforeunload';

export interface PageScript { url: string; source: string; sourceMapURL?: string; functions: V8Function[] }

const withoutHash = (url: string): string => url.split('#')[0]!;

function mapOf(dataUrl: string): SourceMapInput {
  const comma = dataUrl.indexOf(',');
  const body = dataUrl.slice(comma + 1);
  return JSON.parse(dataUrl.slice(0, comma).endsWith(';base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body)) as SourceMapInput;
}

export function pageCoverage(scripts: readonly PageScript[], documents: readonly string[], root: string, apps: ReadonlySet<string> = new Set()): RawCoverage & { unmapped: string[] } {
  const pages = new Set(documents.map(withoutHash));
  const coverage: RawCoverage & { unmapped: string[] } = { result: [], 'source-map-cache': {}, unmapped: [] };
  for (const script of scripts) {
    if (pages.has(withoutHash(script.url)) || apps.has(new URL(script.url).origin)) continue;
    const file = fileOfScript(script.url, root);
    if (file === undefined || !kept(file)) continue;
    if (script.sourceMapURL?.startsWith('data:')) {
      coverage['source-map-cache']![script.url] = { lineLengths: script.source.split('\n').map((line) => line.length), data: mapOf(script.sourceMapURL) };
    } else if (!existsSync(join(root, file))) {
      coverage.unmapped.push(`${script.url} names no file of this checkout, and has no source map read here`);
      continue;
    }
    coverage.result.push({ url: script.url, functions: script.functions });
  }
  return coverage;
}

interface Parsed { url: string; sourceMapURL?: string }
interface Taken { scriptId: string; url: string; functions: V8Function[] }
interface Navigated { frame: { parentId?: string; url: string } }

export interface PageMeasure { readonly problems: readonly string[]; end(): Promise<void> }

export async function measurePage(context: BrowserContext, page: Page, dir = LIVE, root = ROOT, apps: ReadonlySet<string> = new Set()): Promise<PageMeasure> {
  const cdp: CDPSession = await context.newCDPSession(page);
  const into = browserFolder(dir);
  const parsed = new Map<string, Parsed>();
  const sources = new Map<string, string>();
  const documents: string[] = [];
  const problems: string[] = [];
  let taking: Promise<void> = Promise.resolve();
  mkdirSync(into, { recursive: true });

  const sourceOf = async (scriptId: string, url: string): Promise<string> => {
    const key = `${scriptId} ${url}`;
    const known = sources.get(key);
    if (known !== undefined) return known;
    const { scriptSource } = await cdp.send('Debugger.getScriptSource', { scriptId });
    sources.set(key, scriptSource);
    return scriptSource;
  };

  const take = async (): Promise<void> => {
    const { result } = await cdp.send('Profiler.takePreciseCoverage') as { result: Taken[] };
    const scripts: PageScript[] = [];
    for (const script of result.filter((one) => one.url.startsWith('http://') || one.url.startsWith('https://'))) {
      const seen = parsed.get(script.scriptId);
      const sourceMapURL = seen?.url === script.url ? seen.sourceMapURL : undefined;
      scripts.push({ url: script.url, source: await sourceOf(script.scriptId, script.url), functions: script.functions, ...(sourceMapURL ? { sourceMapURL } : {}) });
    }
    writeFileSync(join(into, `${randomUUID()}.json`), JSON.stringify(pageCoverage(scripts, documents, root, apps)));
  };

  const queued = (step: () => Promise<void>): void => {
    taking = taking.then(step).catch((err: unknown) => { problems.push(err instanceof Error ? err.message : String(err)); });
  };

  cdp.on('Debugger.scriptParsed', (event: { scriptId: string } & Parsed) => {
    parsed.set(event.scriptId, { url: event.url, ...(event.sourceMapURL ? { sourceMapURL: event.sourceMapURL } : {}) });
  });
  cdp.on('Page.frameNavigated', ({ frame }: Navigated) => {
    if (frame.parentId === undefined) documents.push(frame.url);
  });
  cdp.on('Debugger.paused', ({ reason }: { reason: string }) => {
    queued(async () => {
      try {
        if (reason === 'EventListener') await take();
      } finally {
        await cdp.send('Debugger.resume');
      }
    });
  });
  await cdp.send('Page.enable');
  await cdp.send('Debugger.enable');
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  await cdp.send('DOMDebugger.setEventListenerBreakpoint', { eventName: LEAVING });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('${LEAVING}', () => {})` });

  return {
    problems,
    async end() {
      queued(take);
      await taking;
      await cdp.detach();
      if (problems.length > 0) throw new Error(`what the page ran could not all be taken: ${problems.join('; ')}`);
    },
  };
}
