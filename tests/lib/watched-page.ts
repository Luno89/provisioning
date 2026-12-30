import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, CDPSession, Locator, Page, Request } from '@playwright/test';
import { Waiting, type Found } from '@koala/provision';
import { measurePage, type PageMeasure } from '../coupling/browser-measure.js';
import { LIVE, measuring } from '../coupling/live.js';
import { ROOT } from '../coupling/artifacts.js';
import { EVIDENCE_VARIABLE } from './failure-evidence.js';
import { until, waiting } from './until.js';
import { shownUrl, urlsHidden } from './shown-url.js';

export type PageReader = Pick<CDPSession, 'send'>;
export interface Recent { console: string[]; responses: string[] }
export interface PageKeeping { folder: string; taken: Promise<void>[] }
export interface Watched { page: Page; problems: string[]; reader: PageReader; unanswered: Set<Request>; navigations?: number; measured?: PageMeasure; recent?: Recent; pages?: PageKeeping; returning?: boolean; scriptsLost?: string[] }

const EXPECTED = [/^401 GET \/api\/auth\/me$/];
const RECENT = 40;
const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED';

const remember = (list: string[], line: string): void => {
  list.push(line);
  if (list.length > RECENT) list.shift();
};

const GIVEN_UP = 'net::ERR_ABORTED';
const PAGE_MAY_ASK_AGAIN = new Set(['fetch', 'xhr']);

const standsOpen = (request: Request): boolean =>
  request.resourceType() === 'eventsource' || (request.method() === 'GET' && new URL(request.url()).searchParams.get('transport') === 'polling');

function unansweredOn(page: Page): Set<Request> {
  const unanswered = new Set<Request>();
  const lost = new Set<Request>();
  const forget = (request: Request): void => { unanswered.delete(request); lost.delete(request); };
  page.on('request', (request) => {
    if (standsOpen(request)) return;
    const leaves = request.isNavigationRequest() && request.frame() === page.mainFrame();
    for (const one of lost) if (leaves || (one.method() === request.method() && one.url() === request.url())) forget(one);
    unanswered.add(request);
  });
  page.on('requestfinished', forget);
  page.on('requestfailed', (request) => {
    if (request.failure()!.errorText === GIVEN_UP || !PAGE_MAY_ASK_AGAIN.has(request.resourceType())) forget(request);
    else lost.add(request);
  });
  return unanswered;
}

export async function watched(context: BrowserContext, env: NodeJS.ProcessEnv = process.env, apps: ReadonlySet<string> = new Set()): Promise<Watched> {
  context.setDefaultTimeout(0);
  context.setDefaultNavigationTimeout(0);
  const page = await context.newPage();
  const problems: string[] = [];
  const recent: Recent = { console: [], responses: [] };
  page.on('pageerror', (err) => problems.push(`uncaught: ${err.message}`));
  page.on('console', (message) => {
    remember(recent.console, `${message.type()}: ${message.text()}`);
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) problems.push(`console: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const said = `${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`;
    remember(recent.responses, said);
    if (watching.returning && response.status() === 401) return;
    if (!EXPECTED.some((expected) => expected.test(said))) problems.push(said);
  });
  const scriptsLost: string[] = [];
  page.on('requestfailed', (request) => {
    const { pathname } = new URL(request.url());
    const why = request.failure()!.errorText;
    remember(recent.responses, `failed ${request.method()} ${pathname}: ${why}`);
    if (request.resourceType() !== 'script' || why !== NETWORK_CHANGED) return;
    scriptsLost.push(pathname);
    void loadedAgainIfBlanked(watching);
  });
  page.on('load', () => { void loadedAgainIfBlanked(watching); });
  const evidence = env[EVIDENCE_VARIABLE];
  const watching: Watched = { page, problems, unanswered: unansweredOn(page), reader: await context.newCDPSession(page), navigations: 0, recent, scriptsLost, ...(evidence ? { pages: { folder: join(evidence, 'pages'), taken: [] } } : {}), ...(measuring(env) ? { measured: await measurePage(context, page, LIVE, ROOT, apps) } : {}) };
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    watching.navigations = (watching.navigations ?? 0) + 1;
    scriptsLost.length = 0;
  });
  return watching;
}

export async function watchingEnded(watching: Watched | undefined): Promise<void> {
  await watching?.measured?.end();
}

export function nothingWentWrong(watching: Watched, during: string): void {
  assert.deepEqual(watching.problems, [], `the page reported problems during ${during}`);
}

const REFUSED = [/^401 /, /Failed to fetch dynamically imported module/, /Unexpected response code: 401$/];

const refusedScript = (problem: string, problems: readonly string[]): boolean => {
  const script = /^console: Refused to execute script from '([^']+)' because its MIME type/.exec(problem)?.[1];
  return script !== undefined && problems.includes(`401 GET ${new URL(script).pathname}`);
};

export async function sessionOver(watching: Watched, what: string): Promise<void> {
  await watching.page.goto('about:blank');
  const others = watching.problems.filter((problem) => !REFUSED.some((refused) => refused.test(problem)) && !refusedScript(problem, watching.problems));
  assert.deepEqual(others, [], `the page reported more than being refused once ${what} ended`);
  watching.problems.length = 0;
}

export async function returning<T>(watching: Watched, come: () => Promise<T>): Promise<T> {
  watching.returning = true;
  try {
    return await come();
  } finally {
    watching.returning = false;
  }
}

export async function refusedBy(watching: Watched): Promise<string | undefined> {
  const refusal = watching.page.getByRole('alert').first();
  if (!(await refusal.isVisible())) return undefined;
  const lost = (watching.recent?.responses ?? []).filter((line) => line.startsWith('failed '));
  return `the page says no: ${await refusal.innerText()}${lost.length > 0 ? ` (${lost.join('; ')})` : ''}`;
}

export type Ended = () => Promise<string | undefined>;

const endedFor = (watching: Watched, ended?: Ended) => async (): Promise<string | undefined> => {
  if (watching.page.isClosed()) return 'the page closed';
  if (watching.problems.length > 0) return urlsHidden(`the page reported ${watching.problems.join('; ')}`);
  return ended?.();
};

interface PageRead { readyState: string; text: string; unloaded?: boolean; couldNotLoad?: boolean }

const READ = '({ readyState: document.readyState, text: document.body ? document.body.innerText : "", unloaded: document.getElementById("unloaded") !== null, couldNotLoad: document.querySelector("#unloaded button") !== null })';

async function readPage(reader: PageReader): Promise<PageRead> {
  const answer = await reader.send('Runtime.evaluate', { expression: READ, returnByValue: true });
  if (answer.exceptionDetails) throw new Error(`the page could not be read: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text}`);
  return answer.result.value as PageRead;
}

async function picturePage(reader: PageReader): Promise<Buffer> {
  const { cssContentSize } = await reader.send('Page.getLayoutMetrics');
  const shot = await reader.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 } });
  return Buffer.from(shot.data, 'base64');
}

export async function pageSays(reader: PageReader): Promise<string> {
  const { text } = await readPage(reader);
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 3).join(' · ');
  return lines.length > 160 ? `${lines.slice(0, 159)}…` : lines;
}

const whereAndWhat = async (watching: Watched): Promise<string> => {
  const says = await pageSays(watching.reader);
  return `the page is at ${shownUrl(watching.page.url())}${says ? ` and says: ${says}` : ' and shows no text'}`;
};

const NOT_KEPT = 'its page is not kept: this run was not started through tests/lib/run-live.ts, which keeps it';
const NOT_ANSWERED = 'the page has not answered yet';

const named = (what: string): string => what.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const unansweredBy = (watching: Watched): string[] => [...watching.unanswered].filter((request) => request.failure() === null).map((request) => urlsHidden(`${request.method()} ${new URL(request.url()).pathname}`));
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function keepPage(watching: Watched, pages: PageKeeping, waitingFor: string, reason: string): string {
  const folder = join(pages.folder, `${String(pages.taken.length + 1).padStart(3, '0')}-${named(waitingFor)}`);
  mkdirSync(folder, { recursive: true });
  const picture = join(folder, 'page.png');
  const text = join(folder, 'text.txt');
  const state = join(folder, 'state.json');
  const facts = { waitingFor, reason, at: new Date().toISOString(), url: shownUrl(watching.page.url()), console: (watching.recent?.console ?? []).map(urlsHidden), responses: (watching.recent?.responses ?? []).map(urlsHidden), unanswered: unansweredBy(watching) };
  let readyState = NOT_ANSWERED;
  let pictured = NOT_ANSWERED;
  const keepState = (): void => { writeFileSync(state, `${JSON.stringify({ ...facts, readyState, picture: pictured }, null, 1)}\n`); };
  keepState();
  writeFileSync(text, `${NOT_ANSWERED}\n`);
  const notTaken = (err: unknown): string => `could not be taken: ${messageOf(err)}`;
  const taken = Promise.all([
    readPage(watching.reader).then((read) => {
      readyState = read.readyState;
      writeFileSync(text, `${read.text}\n`);
    }, (err: unknown) => {
      readyState = notTaken(err);
      writeFileSync(text, `${readyState}\n`);
    }).then(keepState),
    picturePage(watching.reader).then((png) => {
      writeFileSync(picture, png);
      pictured = picture;
    }, (err: unknown) => { pictured = notTaken(err); }).then(keepState),
  ]).then(() => undefined, (err: unknown) => { console.error(`the page kept in ${folder} could not all be written: ${messageOf(err)}`); });
  pages.taken.push(taken);
  return `its page: ${picture}, ${text}, ${state}`;
}

async function loadedAgainIfBlanked(watching: Watched): Promise<void> {
  const lost = watching.scriptsLost ?? [];
  if (lost.length === 0) return;
  try {
    const { readyState, text, unloaded } = await readPage(watching.reader);
    if (lost.length === 0 || readyState !== 'complete' || !(unloaded || text.trim() === '')) return;
    console.log(`    the page at ${shownUrl(watching.page.url())} drew nothing, so loading it again: this computer's network changed while it loaded, and the browser lost ${lost.join(', ')}`);
    lost.length = 0;
    await watching.reader.send('Runtime.evaluate', { expression: 'location.reload()' });
  } catch (err) {
    console.log(`    the page at ${shownUrl(watching.page.url())} moved on or closed before it was known to be blank: ${messageOf(err)}`);
  }
}

const listed = (lines: readonly string[]): string => (lines.length > 0 ? lines.map(urlsHidden).join('\n') : 'nothing');

export async function whatPageLeft(watching: Watched, who: string, shot: string): Promise<string> {
  const pictured = await watching.page.screenshot({ path: shot, fullPage: true }).then(() => `screenshot ${shot}`, (err: unknown) => `no screenshot: ${messageOf(err)}`);
  const text = await readPage(watching.reader).then((read) => read.text.slice(0, 2000) || 'it shows no text', (err: unknown) => `its text could not be read: ${messageOf(err)}`);
  return [
    `── ${who} at ${shownUrl(watching.page.url())} (${pictured}) ──`, text,
    '── what it reported ──', listed(watching.problems),
    '── its console, latest last ──', listed(watching.recent?.console ?? []),
    '── requests refused or lost ──', listed(watching.recent?.responses ?? []),
    '── requests still unanswered ──', listed(unansweredBy(watching)),
  ].join('\n');
}

const AT_REST = 'the page is at rest without it: nothing it asked for is still on its way, and it reads the same twice running';
const COULD_NOT_LOAD = 'the page could not load, and nothing loads it again: nothing it asked for is still on its way, and it reads the same twice running';

function restsWithoutIt(watching: Watched, why: () => string | undefined, drawnBy?: 'drawn by the page'): Ended {
  let before: string | undefined;
  let same = 0;
  return async () => {
    const reason = why();
    const read = reason === undefined || watching.unanswered.size > 0 ? undefined : await readPage(watching.reader);
    const now = read?.readyState !== 'complete' || watching.unanswered.size > 0 ? undefined : JSON.stringify([watching.page.url(), watching.navigations, reason, read.text]);
    same = now !== undefined && now === before ? same + 1 : 0;
    before = now;
    if (same < 2) return undefined;
    if (read?.couldNotLoad) return COULD_NOT_LOAD;
    return drawnBy ? AT_REST : undefined;
  };
}

type Waits = (reason: string, leavesByItself?: 'leaves by itself') => Waiting;

function keptWait<T extends Found>(watching: Watched, what: string, look: (waits: Waits) => Promise<T | Waiting>, ended?: Ended, drawnBy?: 'drawn by the page'): Promise<T> {
  let last: string | undefined;
  let stays: string | undefined;
  let kept = NOT_KEPT;
  const waits: Waits = (reason, leavesByItself) => {
    if (reason !== last && watching.pages) kept = keepPage(watching, watching.pages, what, reason);
    last = reason;
    stays = leavesByItself ? undefined : reason;
    return waiting(reason);
  };
  const callers = endedFor(watching, ended);
  const rests = restsWithoutIt(watching, () => stays, drawnBy);
  return until(what, async () => { stays = undefined; return look(waits); }, async () => (await callers()) ?? rests(), () => kept);
}

const shownIn = (watching: Watched, target: Locator) => async (waits: Waits): Promise<Locator | Waiting> =>
  (await target.first().isVisible() ? target.first() : waits(`not shown; ${await whereAndWhat(watching)}`));

export const seen = (watching: Watched, what: string, target: Locator, ended?: Ended): Promise<Locator> =>
  keptWait(watching, what, shownIn(watching, target), ended);

export const drawn = (watching: Watched, what: string, target: Locator, ended?: Ended): Promise<Locator> =>
  keptWait(watching, what, shownIn(watching, target), ended, 'drawn by the page');

interface InPage {
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
  contains(other: InPage): boolean;
  closest(selector: string): InPage | null;
  getAttribute(name: string): string | null;
  tagName: string;
  outerHTML: string;
}

interface Cover { by: string; leaves: boolean }

export async function pressed(watching: Watched, what: string, target: Locator, ended?: Ended): Promise<void> {
  const reachable = await keptWait(watching, what, async (waits) => {
    const one = target.first();
    if (!(await one.isVisible())) return waits(`not shown; ${await whereAndWhat(watching)}`);
    if (!(await one.isEnabled())) return waits(`shown, but disabled; ${await whereAndWhat(watching)}`);
    await one.scrollIntoViewIfNeeded();
    const cover = await one.evaluate((element: InPage): Cover | null => {
      const box = element.getBoundingClientRect();
      const top = (globalThis as unknown as { document: { elementFromPoint(x: number, y: number): InPage | null } }).document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (!top) return { by: 'the edge of the window', leaves: false };
      if (element === top || element.contains(top)) return null;
      const dialog = top.closest('[role="dialog"]');
      const over = dialog ?? top;
      const label = over.getAttribute('aria-label');
      return { by: label ? `${over.getAttribute('role') ?? over.tagName.toLowerCase()} "${label}"` : over.outerHTML.slice(0, 160), leaves: dialog === null };
    });
    return cover ? waits(`covered by ${cover.by}; ${await whereAndWhat(watching)}`, cover.leaves ? 'leaves by itself' : undefined) : one;
  }, ended, 'drawn by the page');
  await reachable.click();
}

export async function filled(watching: Watched, what: string, target: Locator, value: string, ended?: Ended): Promise<void> {
  const box = await keptWait(watching, what, async (waits) => {
    const one = await shownIn(watching, target)(waits);
    if (one instanceof Waiting) return one;
    return (await one.isEditable()) ? one : waits(`shown, but takes no typing; ${await whereAndWhat(watching)}`);
  }, ended, 'drawn by the page');
  await box.fill(value);
}

export const reached =(watching: Watched, what: string, at: (url: URL) => boolean, ended?: Ended): Promise<URL> =>
  keptWait(watching, what, async (waits) => { const now = new URL(watching.page.url()); return at(now) ? now : waits(await whereAndWhat(watching)); }, ended);
