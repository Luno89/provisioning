import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scratchFolder } from '@koala/engine-core/files';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import { SERVER_CLOSED, SESSION_TOKEN, SESSION_TOKEN_DUE } from '@koala/engine-core/socket-again';
import { CLI_ROOT, fakeCliRoot, jsonOf, rootDown } from '@koala/engine-core/testing/cli-root';
import { clearCliConfig, saveCliConfig, type CliConfig } from './cli-config.js';
import type { Socket } from 'socket.io-client';
import { liveOn, type Live } from './live.js';
import type { CliIo } from './signed-in.js';

const NOW = 1_000_000;
const KOALA = { id: 'inst-ada', address: 'https://ada.koala.test' };
const SIGN_IN: CliConfig = { rootUrl: CLI_ROOT, accessToken: 'at', refreshToken: 'rt', expiresAtMs: NOW + 1_200_000, person: { id: 'ada', email: 'ada@example.com' } };

let folder: string;
let warned: string[];
let root: 'gives' | 'refuses' | 'down';
let given: number;
let reach: typeof fetch;
let live: Live | undefined;

beforeEach(async () => {
  folder = scratchFolder('koala-live');
  [warned, root, given, live] = [[], 'gives', 0, undefined];
  await saveCliConfig(folder, SIGN_IN);
  const fake = await fakeCliRoot(() => {
    given += 1;
    if (root === 'refuses') return jsonOf(400, { error: 'invalid_target', error_description: 'there is no Koala here that is yours or shared with you' });
    return jsonOf(200, { access_token: `token-${given}`, token_type: 'Bearer', issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', expires_in: 300 });
  });
  reach = (input, init) => (root === 'down' ? rootDown(input) : fake.reach(input, init));
});

afterEach(() => {
  live?.close();
  rmSync(folder, { recursive: true, force: true });
});

const cli = (): CliIo => ({
  folder, reach: (input, init) => reach(input, init), now: () => NOW, alone: (_lock, work) => work(), warn: (line) => warned.push(line),
  say: () => undefined, openBrowser: async () => undefined, stoppable: (work) => work(new AbortController().signal),
});

function koalaSide() {
  const heard = new EventEmitter();
  const sent: Array<[string, unknown]> = [];
  const handed: unknown[] = [];
  let waitedFor: ((what: unknown) => void) | undefined;
  const told = (what: unknown): void => { waitedFor?.(what); };
  let auth: (answer: (data: Record<string, unknown>) => void) => void = () => undefined;
  const socket = {
    connected: false, active: false,
    on: (event: string, run: (...said: unknown[]) => void) => { heard.on(event, run); return socket; },
    emit: (event: string, said: unknown) => { sent.push([event, said]); told(event); return socket; },
    connect: () => { auth((data) => { handed.push(data.token); told('connecting'); }); return socket; },
    close: () => {
      socket.connected = false;
      told('closed');
      return socket;
    },
  };
  const again: Reopening = { ...reopening(), seconds: 5, reset: () => undefined, after: async () => undefined };
  const opened = (url: string, options: { auth: typeof auth }): Socket => {
    expect(url).toBe(KOALA.address);
    auth = options.auth;
    socket.connect();
    return socket as unknown as Socket;
  };
  return {
    sent, handed, socket, over: { again, connect: opened },
    says: (event: string, ...said: unknown[]) => { heard.emit(event, ...said); },
    lets: () => {
      socket.connected = true;
      heard.emit('connect');
    },
    next: (what: string) => new Promise<void>((done) => { waitedFor = (told) => { if (told === what) done(); }; }),
  };
}

const connected = async () => {
  const koala = koalaSide();
  const connecting = koala.next('connecting');
  live = liveOn(cli(), { config: SIGN_IN, koala: KOALA }, koala.over);
  await connecting;
  koala.lets();
  return { koala, live };
};

const endOf = (one: Live): Promise<string> => one.ended.then(() => 'closed', (err: Error) => err.message);

describe('the CLI\'s live connection to a Koala', () => {
  it('signs in with a fresh token for that Koala, and hears what it pushes', async () => {
    const { koala, live: open } = await connected();
    const heard: unknown[] = [];
    open.on('turn-log', (said) => heard.push(said));
    koala.says('turn-log', { turnId: 't1', seq: 1 });
    expect([koala.handed, heard, warned]).toEqual([['token-1'], [{ turnId: 't1', seq: 1 }], []]);
  });

  it('hands over a fresh token when the Koala says the one it holds is running out, and stays open', async () => {
    const { koala } = await connected();
    const sent = koala.next(SESSION_TOKEN);
    koala.says(SESSION_TOKEN_DUE);
    await sent;
    expect([koala.sent, koala.socket.connected]).toEqual([[[SESSION_TOKEN, { token: 'token-2' }]], true]);
  });

  it('says so and stays open when root cannot be reached for the fresh token', async () => {
    const { koala, live: open } = await connected();
    const again = koala.next('connecting');
    root = 'down';
    koala.says(SESSION_TOKEN_DUE);
    await expect.poll(() => warned.join()).toContain('https://root.test cannot be reached');
    expect([koala.sent, koala.socket.connected]).toEqual([[], true]);
    root = 'gives';
    koala.socket.connected = false;
    koala.says('disconnect', SERVER_CLOSED);
    await again;
    expect(koala.handed).toEqual(['token-1', 'token-2']);
    expect(warned.at(-1)).toBe('koala connects to https://ada.koala.test again in 5 s');
    open.close();
    expect(await endOf(open)).toBe('closed');
  });

  it('tells whoever follows each time it is open, so what was missed meanwhile is read', async () => {
    const { koala, live: open } = await connected();
    let times = 0;
    open.opened(() => { times += 1; });
    expect(times).toBe(1);
    const again = koala.next('connecting');
    koala.socket.connected = false;
    koala.says('disconnect', SERVER_CLOSED);
    await again;
    koala.lets();
    expect(times).toBe(2);
  });

  it('ends with root\'s reason when root gives no more tokens for that Koala', async () => {
    const { koala, live: open } = await connected();
    root = 'refuses';
    koala.says(SESSION_TOKEN_DUE);
    expect(await endOf(open)).toBe('root refused: there is no Koala here that is yours or shared with you');
    expect(koala.socket.connected).toBe(false);
  });

  it('ends with root\'s reason when the Koala closed it and root refuses the token to open it again', async () => {
    const { koala, live: open } = await connected();
    const again = koala.next('connecting');
    root = 'refuses';
    koala.socket.connected = false;
    koala.says('disconnect', SERVER_CLOSED);
    await again;
    koala.says('connect_error', new Error('Unauthorized'));
    expect(await endOf(open)).toBe('root refused: there is no Koala here that is yours or shared with you');
  });

  it('ends with the Koala\'s reason when the Koala refuses the token root gave', async () => {
    const { koala, live: open } = await connected();
    koala.socket.connected = false;
    koala.says('connect_error', new Error('Unauthorized: you are not on this Koala'));
    expect(await endOf(open)).toBe('the Koala at https://ada.koala.test refused: Unauthorized: you are not on this Koala');
  });

  it('ends at once when the person signs out on this computer', async () => {
    const { koala, live: open } = await connected();
    await clearCliConfig(folder);
    expect(await endOf(open)).toBe('you are not signed in; run koala login');
    expect(koala.socket.connected).toBe(false);
  });

  it('ends at once when someone else signs in on this computer, and goes on when the same person\'s sign-in is only renewed', async () => {
    const { koala, live: open } = await connected();
    await saveCliConfig(folder, { ...SIGN_IN, accessToken: 'at-2' });
    const sent = koala.next(SESSION_TOKEN);
    koala.says(SESSION_TOKEN_DUE);
    await sent;
    expect(koala.socket.connected).toBe(true);
    await saveCliConfig(folder, { ...SIGN_IN, person: { id: 'bob', email: 'bob@example.com' } });
    expect(await endOf(open)).toBe('this computer is now signed in as bob@example.com, not ada@example.com');
  });

  it('closes when the command that opened it is done, and opens no more', async () => {
    const { koala, live: open } = await connected();
    open.close();
    koala.says('disconnect', SERVER_CLOSED);
    expect(await endOf(open)).toBe('closed');
    expect([koala.socket.connected, koala.handed]).toEqual([false, ['token-1']]);
  });
});
