import { rmSync } from 'node:fs';
import { afterEach, beforeEach } from 'vitest';
import { ignore } from '@koala/engine-core/failures';
import { scratchFolder } from '@koala/engine-core/files';
import { CLI_ROOT, fakeCliRoot, jsonOf, rootDown, signInWith, type FakeCliRoot } from '@koala/engine-core/testing/cli-root';
import { TOKEN_EXCHANGE } from '@koala/engine-core/root-client';
import type { CliConfig } from '../cli-config.js';
import { run } from '../run.js';
import type { CliIo } from '../signed-in.js';

export const NOW = 1_000_000;
export const OWN = { id: 'inst-ada', url: 'https://ada.koala.test' };
export const SIGN_IN: CliConfig = { rootUrl: CLI_ROOT, accessToken: 'at', refreshToken: 'rt', expiresAtMs: NOW + 1_200_000, person: { id: 'ada', email: 'ada@example.com' } };
export const SHOP = { instanceId: 'inst-bob', projectId: 'p1', name: 'Shop', ownerEmail: 'bob@example.com', open: true, koalaAddress: 'https://bob.koala.test' };

export const onOwn = (path: string): string => `${OWN.url}/api${path}`;

export interface KoalaWorld {
  folder: string;
  root: FakeCliRoot;
  stop: AbortController;
  heard: (line: string) => void;
  silent: (() => void) | undefined;
  readonly io: CliIo;
  readonly answers: Record<string, unknown>;
  readonly refreshed: { person: string; ended: boolean };
  readonly down: Set<string>;
  readonly bearers: Array<{ at: string; token: string }>;
  readonly asked: string[];
  readonly sent: Array<{ asked: string; type: string | null; body: unknown }>;
  readonly said: string[];
  readonly warned: string[];
  koala(...argv: string[]): Promise<number>;
}

export function koalaWorld(): KoalaWorld {
  let last: Promise<unknown> = Promise.resolve();
  const alone = <T>(_lock: string, work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work);
    last = mine.catch(ignore('the command whose turn it was says how it failed; the next one only waits for it'));
    return mine;
  };

  const reach: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (world.silent) {
      world.silent();
      return new Promise(() => undefined);
    }
    if (world.down.has(url.origin)) return rootDown(input);
    if (!url.pathname.startsWith('/api/')) return world.root.reach(input, init);
    const headers = new Headers(init?.headers);
    const asked = `${init?.method ?? 'GET'} ${url.href}`;
    world.asked.push(asked);
    world.bearers.push({ at: `${url.origin}${url.pathname}`, token: headers.get('authorization') ?? 'none' });
    if (init?.method && init.method !== 'GET') world.sent.push({ asked, type: headers.get('content-type'), body: init.body });
    const answer = world.answers[`${url.origin}${url.pathname}`];
    if (answer instanceof Response) return answer;
    return answer === undefined ? jsonOf(404, { error: 'no such page' }) : jsonOf(200, answer);
  };

  const io: CliIo = {
    get folder() { return world.folder; },
    reach, alone, now: () => NOW,
    warn: (line) => { world.warned.push(line); },
    openBrowser: async () => { throw new Error('there is no browser here'); },
    ask: async (question) => { throw new Error(`nobody is here to answer "${question}"`); },
    say: (line) => {
      world.said.push(line);
      world.heard(line);
    },
    stoppable: (work) => work(world.stop.signal),
  };

  const world: KoalaWorld = {
    folder: '', root: undefined as unknown as FakeCliRoot, stop: new AbortController(), heard: () => undefined, silent: undefined,
    io, answers: {}, refreshed: { person: 'ada', ended: false }, down: new Set(), bearers: [], asked: [], sent: [], said: [], warned: [],
    koala: (...argv) => run(argv, io),
  };

  beforeEach(async () => {
    world.folder = scratchFolder('koala-cli');
    Object.assign(world.refreshed, { person: 'ada', ended: false });
    world.root = await fakeCliRoot(async (form, idToken) => {
      if (form.get('grant_type') === TOKEN_EXCHANGE) return jsonOf(200, { access_token: `to ${form.get('resource')}`, token_type: 'Bearer', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', expires_in: 300 });
      if (world.refreshed.ended) return jsonOf(400, { error: 'invalid_grant', error_description: 'grant request is invalid' });
      return signInWith(await idToken({ sub: world.refreshed.person, email: `${world.refreshed.person}@example.com` }), { access: 'at-2', refresh: 'rt-2' });
    });
    for (const key of Object.keys(world.answers)) delete world.answers[key];
    Object.assign(world.answers, {
      [`${CLI_ROOT}/api/instances/mine`]: { instance: { ...OWN, status: 'ready', watch: { notifyWhenUnreachable: true } }, can: [] },
      [`${CLI_ROOT}/api/people/projects`]: { projects: [SHOP, { ...SHOP, projectId: 'p2', name: 'Blog' }], apps: [] },
    });
    world.down.clear();
    for (const list of [world.bearers, world.asked, world.sent, world.said, world.warned]) list.length = 0;
    [world.stop, world.heard, world.silent] = [new AbortController(), () => undefined, undefined];
    last = Promise.resolve();
  });
  afterEach(() => { rmSync(world.folder, { recursive: true, force: true }); });

  return world;
}
