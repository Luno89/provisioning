import { describe, expect, it, vi } from 'vitest';
import { MACHINE_CLIENT_TOKEN } from '@koala/engine-core/machine-join';
import { connectAgainIfRefused, followedAccess, keepTokenFresh, koalaSocket, whenRootNamesKoala, type KoalaAccess } from './koala-access.js';

interface OpenedSocket { on(event: string, heard: (...args: unknown[]) => void): void; close(): void; heard: Map<string, (...args: unknown[]) => void>; closes: number; connects: number; disconnects: number; emitted: unknown[][]; connected: boolean }
const opened = vi.hoisted(() => ({ auth: [] as Array<(answer: (data: Record<string, unknown>) => void) => void>, sockets: [] as OpenedSocket[] }));
vi.mock('socket.io-client', () => ({
  io: (_url: string, options: { auth: (answer: (data: Record<string, unknown>) => void) => void }) => {
    opened.auth.push(options.auth);
    const socket = {
      heard: new Map<string, (...args: unknown[]) => void>(),
      closes: 0,
      connects: 0,
      disconnects: 0,
      connected: true,
      emitted: [] as unknown[][],
      emit(...args: unknown[]) { socket.emitted.push(args); return socket; },
      on(event: string, heard: (...args: unknown[]) => void) { socket.heard.set(event, heard); },
      close() { socket.closes += 1; },
      connect() { socket.connects += 1; return socket; },
      disconnect() { socket.disconnects += 1; return socket; },
    };
    opened.sockets.push(socket);
    return socket;
  },
}));

const RESOURCE = 'urn:koala:instance:inst-1';

function world(answers: Array<string | Error>, refused?: Error) {
  let now = 1_000;
  let renewsAt: number | undefined = 61_000;
  const waits: Array<{ ms: number; then: () => void; cancelled: boolean; fired?: boolean }> = [];
  const applied: string[] = [];
  const said: string[] = [];
  const asked: string[] = [];
  const minted = async (resource: string) => {
    asked.push(resource);
    const answer = answers.shift();
    if (!answer) throw new Error('the test gave no more tokens');
    if (answer instanceof Error) throw answer;
    renewsAt = now + 60_000;
    return answer;
  };
  const access = followedAccess({
    token: minted,
    freshToken: minted,
    renewsAt: (resource) => (resource === RESOURCE ? renewsAt : undefined),
  });
  const fresh = () => keepTokenFresh({
    access,
    resource: RESOURCE,
    apply: async (token) => {
      if (refused) throw refused;
      applied.push(token);
    },
    say: (line) => said.push(line),
    now: () => now,
    after: (ms, then) => {
      const wait = { ms, then, cancelled: false };
      waits.push(wait);
      return () => { wait.cancelled = true; };
    },
  });
  const settle = () => new Promise<void>((done) => { setImmediate(done); });
  const elapse = async () => {
    const wait = waits.at(-1)!;
    now += wait.ms;
    wait.fired = true;
    wait.then();
    await settle();
  };
  const held = (at: number | undefined) => { renewsAt = at; };
  const pass = (ms: number) => { now += ms; };
  const pending = () => waits.filter((wait) => !wait.cancelled && !wait.fired).map((wait) => wait.ms);
  return { fresh, held, waits, applied, said, asked, elapse, pass, pending, access, settle };
}

describe('a machine keeping its token for its Koala fresh', () => {
  it('takes a fresh token when the one it holds is due, hands it on, and does the same when that one is due', async () => {
    const machine = world(['access-2', 'access-3']);
    machine.fresh();
    expect(machine.waits.map((wait) => wait.ms)).toEqual([60_000]);
    await machine.elapse();
    expect(machine.applied).toEqual(['access-2']);
    expect(machine.waits.map((wait) => wait.ms)).toEqual([60_000, 60_000]);
    await machine.elapse();
    expect(machine.applied).toEqual(['access-2', 'access-3']);
    expect(machine.asked).toEqual([RESOURCE, RESOURCE]);
    expect(machine.said).toEqual([]);
  });

  it('says why when root gives it no fresh token, and asks no more', async () => {
    const machine = world([new Error('invalid_client')]);
    machine.fresh();
    await machine.elapse();
    expect(machine.applied).toEqual([]);
    expect(machine.said).toEqual(['this machine could not take a fresh token for its Koala from root (invalid_client); it hands its Koala\'s Temporal the next one it takes, and the one it holds ends meanwhile']);
    expect(machine.waits).toHaveLength(1);
  });

  it('asks root again after a pause when root cannot be reached just then, as while root restarts, and goes on renewing once it answers', async () => {
    const machine = world([new TypeError('fetch failed'), 'access-2']);
    machine.fresh();
    await machine.elapse();
    expect(machine.applied).toEqual([]);
    expect(machine.said).toEqual(['root could not give this machine a fresh token for its Koala just now (the connection to it failed (fetch failed)); it asks again in 5 s']);
    const paused = (): number => machine.waits[1]!.ms;
    expect(machine.waits).toHaveLength(2);
    expect(machine.waits[0]!.ms).toBe(60_000);
    expect(paused()).toBeGreaterThanOrEqual(2_500);
    expect(paused()).toBeLessThanOrEqual(5_000);
    await machine.elapse();
    expect(machine.applied).toEqual(['access-2']);
    expect(machine.waits.map((wait) => wait.ms)).toEqual([60_000, paused(), 60_000]);
  });

  it('says why when its Koala\'s Temporal cannot be handed the fresh token, as once its worker\'s connection closed, and renews no more for that worker', async () => {
    const machine = world(['access-2'], new Error('the connection is closed'));
    machine.fresh();
    await machine.elapse();
    expect(machine.applied).toEqual([]);
    expect(machine.said).toEqual(['its Koala\'s Temporal could not be handed this machine\'s fresh token: the connection is closed']);
    expect(machine.pending()).toEqual([]);
  });

  it('says so, waiting on nothing, when it holds no token for its Koala to keep fresh', () => {
    const machine = world([]);
    machine.held(undefined);
    machine.fresh();
    expect(machine.waits).toEqual([]);
    expect(machine.said).toEqual(['this machine holds no token for its Koala to keep fresh; it takes one as it starts its work again']);
  });

  it('stops renewing once stopped', async () => {
    const machine = world(['access-2']);
    const stop = machine.fresh();
    stop();
    expect(machine.waits[0]!.cancelled).toBe(true);
    await machine.access.freshToken(RESOURCE);
    await machine.settle();
    expect(machine.applied).toEqual([]);
  });

  it('hands on at once a fresh token the machine took for its Koala elsewhere, as when it connects to its Koala again once root is back, and renews from that one', async () => {
    const machine = world(['access-2', 'access-3']);
    machine.fresh();
    machine.pass(30_000);
    expect(await machine.access.freshToken(RESOURCE)).toBe('access-2');
    await machine.settle();
    expect(machine.applied).toEqual(['access-2']);
    expect(machine.pending()).toEqual([60_000]);
    expect(machine.waits[0]!.cancelled).toBe(true);
    await machine.elapse();
    expect(machine.applied).toEqual(['access-2', 'access-3']);
  });

  it('takes up renewing again once the machine takes a fresh token for its Koala after root refused it one, so its Koala\'s Temporal never holds an ended one', async () => {
    const machine = world([new Error('invalid_client'), 'access-2']);
    machine.fresh();
    await machine.elapse();
    expect(machine.pending()).toEqual([]);
    await machine.access.freshToken(RESOURCE);
    await machine.settle();
    expect(machine.applied).toEqual(['access-2']);
    expect(machine.pending()).toEqual([60_000]);
  });

  it('tells whoever follows a Koala\'s token each new token for that Koala once, and nothing when the machine is given back the one it holds', async () => {
    const again = followedAccess({ token: async () => 'access-2', freshToken: async () => 'access-2', renewsAt: () => undefined });
    const heard: string[] = [];
    again.onToken(RESOURCE, (token) => heard.push(token));
    await again.token(RESOURCE);
    await again.freshToken(RESOURCE);
    await again.token('urn:koala:instance:another');
    expect(heard).toEqual(['access-2']);
  });
});

describe('a machine connecting to its Koala', () => {
  const refusedWhenTokenFails = async (failing: Error) => {
    const access: KoalaAccess = { token: async () => 'held', freshToken: async () => { throw failing; }, renewsAt: () => undefined };
    const said: string[] = [];
    const again = { seconds: 5, take: () => 5000, atLeast: () => undefined, later: () => { throw new Error('asked again through after()'); }, after: async () => undefined, reset: () => undefined };
    koalaSocket({ url: 'http://koala.test', resource: RESOURCE, access, auth: { bundle: 'b1' }, say: (line) => said.push(line), again });
    const opening = opened.sockets.at(-1)!;
    const answered = await new Promise<Record<string, unknown>>((done) => opened.auth.at(-1)!(done));
    opening.heard.get('connect_error')!(new Error('Unauthorized: send a token root gave this machine for this Koala'));
    await new Promise((done) => { setImmediate(done); });
    return { answered, said, connects: opening.connects };
  };

  it('connects with a fresh token root gives it for its Koala beside its own details, asking root for that Koala alone', async () => {
    const asked: string[] = [];
    const access: KoalaAccess = { token: async () => 'held', freshToken: async (resource) => { asked.push(resource); return 'fresh-for-koala'; }, renewsAt: () => undefined };
    const said: string[] = [];
    koalaSocket({ url: 'http://koala.test', resource: RESOURCE, access, auth: { bundle: 'b1' }, say: (line) => said.push(line) });
    const answered = await new Promise<Record<string, unknown>>((done) => opened.auth.at(-1)!(done));
    expect(answered).toEqual({ bundle: 'b1', token: 'fresh-for-koala' });
    expect(asked).toEqual([RESOURCE]);
    expect(said).toEqual([]);
  });

  it('says root gave it no token for its Koala, and why, as it connects without one', async () => {
    const machine = await refusedWhenTokenFails(new Error('root is restarting'));
    expect(machine.said[0]).toBe('this machine could not take a token for its Koala from root (root is restarting)');
  });

  it('connects with only its own details, no token, when root cannot give it one just now, and connects again after a pause once its Koala refuses it for that', async () => {
    const machine = await refusedWhenTokenFails(Object.assign(new Error('unexpected HTTP response status code', { cause: new Response('', { status: 503 }) }), { name: 'ClientError' }));
    expect(machine.answered).toEqual({ bundle: 'b1' });
    expect(machine.connects).toBe(1);
    expect(machine.said).toContain('this machine connects to its Koala again in 5 s');
  });

  it('connects to its Koala again no more, saying why, when root refuses this machine a token for good', async () => {
    const machine = await refusedWhenTokenFails(Object.assign(new Error('server responded with an error in the response body'), { name: 'ResponseBodyError', status: 401, error: 'invalid_client' }));
    expect(machine.connects).toBe(0);
    expect(machine.said).toContain('its Koala refused this machine, because root refused it a token for good (it refused: server responded with an error in the response body); it asks its Koala again only once root names its Koala again');
  });

  it('closes its socket and connects again no more once the machine closed it', async () => {
    const access: KoalaAccess = { token: async () => 'held', freshToken: async () => 'held', renewsAt: () => undefined };
    const said: string[] = [];
    const again = { seconds: 5, take: () => 5000, atLeast: () => undefined, later: () => { throw new Error('asked again through after()'); }, after: async () => undefined, reset: () => undefined };
    const socket = koalaSocket({ url: 'http://koala.test', resource: RESOURCE, access, auth: {}, say: (line) => said.push(line), again });
    const opening = opened.sockets.at(-1)!;
    socket.close();
    opening.heard.get('disconnect')!('io server disconnect');
    await new Promise((done) => { setImmediate(done); });
    expect(opening.closes).toBe(1);
    expect(opening.connects).toBe(0);
    expect(said).toEqual([]);
  });

  it('hands its Koala the token it holds before the first thing it sends, and again only when root gave it another, each event after its token', async () => {
    const tokens = ['first', 'first', 'second'];
    const access: KoalaAccess = { token: async () => tokens.shift()!, freshToken: async () => 'first', renewsAt: () => undefined };
    const socket = koalaSocket({ url: 'http://koala.test', resource: RESOURCE, access, auth: {}, say: () => undefined });
    const opening = opened.sockets.at(-1)!;
    socket.emit('machine:work', 1);
    socket.emit('machine:work', 2);
    socket.emit('machine:work', 3);
    await new Promise((done) => { setImmediate(done); });
    expect(opening.emitted).toEqual([
      [MACHINE_CLIENT_TOKEN, { token: 'first' }],
      ['machine:work', 1],
      ['machine:work', 2],
      [MACHINE_CLIENT_TOKEN, { token: 'second' }],
      ['machine:work', 3],
    ]);
  });

  it('sends nothing, says why and connects again, asking root again, when root cannot give it a token for what it sends', async () => {
    const access: KoalaAccess = { token: async () => { throw new Error('root is restarting'); }, freshToken: async () => 'first', renewsAt: () => undefined };
    const said: string[] = [];
    const socket = koalaSocket({ url: 'http://koala.test', resource: RESOURCE, access, auth: {}, say: (line) => said.push(line) });
    const opening = opened.sockets.at(-1)!;
    socket.emit('machine:work', 1);
    await new Promise((done) => { setImmediate(done); });
    expect(opening.emitted).toEqual([]);
    expect(said).toEqual(['its Koala was not sent machine:work: this machine could not take a token for it from root (root is restarting); it connects again, asking root again']);
    expect({ disconnects: opening.disconnects, connects: opening.connects }).toEqual({ disconnects: 1, connects: 1 });
  });

  it('asks its Koala again only when its Koala refused it and it has stopped trying', () => {
    const connects: string[] = [];
    const socket = (active: boolean) => ({ active, connect: () => { connects.push(active ? 'active' : 'refused'); return undefined as never; } });
    expect(connectAgainIfRefused(socket(true))).toBe(false);
    expect(connectAgainIfRefused(socket(false))).toBe(true);
    expect(connects).toEqual(['refused']);
  });
});

describe('root naming this machine\'s Koala', () => {
  it('starts the work the first time, asks the same Koala again when root names it again, and says it moved when root names another', () => {
    expect(whenRootNamesKoala(undefined, 'http://koala.test')).toBe('start');
    expect(whenRootNamesKoala({ url: 'http://koala.test' }, 'http://koala.test')).toBe('again');
    expect(whenRootNamesKoala({ url: 'http://koala.test' }, 'http://elsewhere.test')).toBe('moved');
  });
});
