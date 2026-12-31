import { rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scratchFolder } from '@koala/engine-core/files';
import { CLI_ROOT, CLI_ROOT_ISSUER, fakeCliRoot, signInWith, type FakeCliRoot } from '@koala/engine-core/testing/cli-root';
import { loadCliConfig } from './cli-config.js';
import { run, STOPPED } from './run.js';
import { SignInStopped } from './stopping.js';

let folder: string;
let root: FakeCliRoot;
let nonce: string;
let said: string[];
let warned: string[];
let stop: AbortController;

beforeEach(async () => {
  folder = scratchFolder('koala-login');
  [said, warned, stop] = [[], [], new AbortController()];
  root = await fakeCliRoot(async (_form, idToken) => signInWith(await idToken({ nonce })));
});
afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

interface Asked {
  back(answer: Record<string, string>): Promise<string>;
  port: number;
}

const loginWith = (browser: (asked: Asked) => void): Promise<number> => run(['login', '--root', CLI_ROOT], {
  folder, reach: root.reach, alone: (_lock, work) => work(), now: () => 1_000, say: (line) => said.push(line), warn: (line) => warned.push(line),
  stoppable: (work) => work(stop.signal),
  ask: async (question) => { throw new Error(`a sign-in asks nothing here, and it asked "${question}"`); },
  openBrowser: async (url) => {
    const asking = new URL(url).searchParams;
    nonce = asking.get('nonce')!;
    const at = new URL(asking.get('redirect_uri')!);
    browser({
      port: Number(at.port),
      back: async (answer) => (await fetch(`${at.href}?${new URLSearchParams({ ...answer, state: asking.get('state')!, iss: CLI_ROOT_ISSUER }).toString()}`)).text(),
    });
  },
});

describe('signing in through the browser', () => {
  it('ends signed in, and says so in the browser and in the terminal', async () => {
    let shown: Promise<string> | undefined;
    expect(await loginWith(({ back }) => { shown = back({ code: 'c1' }); })).toBe(0);
    expect(await shown).toBe('You are signed in as ada@example.com. You can close this tab and go back to your terminal.');
    expect(said.at(-1)).toBe(`Signed in to ${CLI_ROOT} as ada@example.com.`);
    expect((await loadCliConfig(folder))?.person.id).toBe('ada');
  });

  it('ends when the person refuses it at root, with the reason in both places, and keeps nothing', async () => {
    let shown: Promise<string> | undefined;
    expect(await loginWith(({ back }) => { shown = back({ error: 'access_denied', error_description: 'you refused it' }); })).toBe(1);
    expect(await shown).toBe('You are not signed in: root refused: you refused it');
    expect(warned).toEqual(['root refused: you refused it']);
    expect(await loadCliConfig(folder)).toBeUndefined();
  });

  it('ends though the browser holds open a connection it never asked anything on, as browsers do', async () => {
    let held: Socket | undefined;
    try {
      expect(await loginWith(({ back, port }) => { held = connect(port, '127.0.0.1', () => { void back({ code: 'c1' }); }); })).toBe(0);
    } finally {
      held?.destroy();
    }
  });

  it('ends when the person stops it, whether or not the browser is still open, saying nobody was signed in', async () => {
    expect(await loginWith(() => { stop.abort(new SignInStopped()); })).toBe(STOPPED);
    expect(warned).toEqual(['you stopped the sign-in, so this computer is not signed in']);
    expect(await loadCliConfig(folder)).toBeUndefined();
    expect(root.asked).toEqual([]);
  });

  it('tells the person who closed their browser how to go on and how to stop, since a closed browser tells the terminal nothing', async () => {
    await loginWith(() => { stop.abort(new SignInStopped()); });
    expect(said.join('\n')).toMatch(/closed it.*open this on this computer: https:\/\/root\.test\/oidc\/auth.*Ctrl-C to stop/s);
  });
});
