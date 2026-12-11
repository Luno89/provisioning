import { afterEach, describe, expect, it, vi } from 'vitest';
import { KOALA_INSTALL_FOLLOW_BEAT_MS } from '@koala/engine-core/koala-install';
import { reopening } from '@koala/engine-core/reopening';
import { followInstall, type InstallFollow } from './follow-install.js';

const event = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`;
const install = (state: string, more: Record<string, string> = {}) => ({ id: 'install-1', machineId: 'device-1', state, at: '2026-11-18T10:00:00.000Z', ...more });
const ready = event({ install: install('ready', { stage: 'koala', title: 'Koala' }), url: 'https://bobby.koala.app' });

const streamOf = (text: string, cut = false): Response => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(text));
    if (cut) controller.error(new TypeError('terminated'));
    else controller.close();
  },
}), { status: 200 });

const heldOpen = (text: string, signal: AbortSignal | undefined): Response => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(new TextEncoder().encode(text));
    signal?.addEventListener('abort', () => { controller.error(signal.reason); }, { once: true });
  },
}), { status: 200 });

type Answer = Response | Error | ((signal: AbortSignal | undefined) => Response);

function following(answers: Answer[], more: Partial<InstallFollow> = {}) {
  const said: string[] = [];
  const asked: string[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    asked.push(String((init?.headers as Record<string, string>).authorization));
    const next = answers.shift();
    if (!next) throw new Error('asked again after the last answer');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(init?.signal ?? undefined) : next;
  }) as unknown as typeof fetch;
  const run = followInstall({
    rootUrl: 'https://root.koala.test', token: async () => 'token-1', fetch: fetchImpl, say: (line: string) => { said.push(line); }, section: () => undefined,
    interrupted: new AbortController().signal, reopening: reopening(1), ...more,
  });
  return { run, said, asked };
}

const refused = (): Error => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });

describe('following how putting Koala on this machine goes', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('says root cannot be reached yet and asks again until it answers, then follows to ready', async () => {
    const world = following([refused(), new Response('root is restarting', { status: 503 }), streamOf(ready)]);
    expect(await world.run).toBe('ready');
    expect(world.asked).toHaveLength(3);
    expect(world.said.filter((line) => line.startsWith('root cannot be reached yet'))).toEqual([
      'root cannot be reached yet (it refused the connection (ECONNREFUSED)); following again',
      'root cannot be reached yet (it answered 503); following again',
    ]);
    expect(world.said.at(-1)).toBe('Koala is ready at https://bobby.koala.app');
  });

  it('says the connection dropped and follows again when the stream is cut after it was heard', async () => {
    const chart = event({ install: install('installing', { stage: 'chart', title: 'Installing Koala\'s chart' }) });
    const world = following([streamOf(chart, true), streamOf(ready)]);
    expect(await world.run).toBe('ready');
    expect(world.asked).toHaveLength(2);
    expect(world.said.some((line) => /^The connection to root dropped \(.+\); following again$/.test(line))).toBe(true);
  });

  it('ends with why, never asking again, when root refuses for good', async () => {
    const world = following([new Response('no', { status: 403 })]);
    await expect(world.run).rejects.toThrow('root would not say how putting Koala on this machine goes (403): no');
    expect(world.asked).toHaveLength(1);
  });

  it('ends with why when the connection can never be made', async () => {
    const world = following([Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('no such host'), { code: 'ENOTFOUND' }) })]);
    await expect(world.run).rejects.toThrow(/^root could not be asked how putting Koala on this machine goes: /);
    expect(world.asked).toHaveLength(1);
  });

  it('is told nothing is being installed when root answers 204', async () => {
    expect(await following([new Response(null, { status: 204 })]).run).toBe('none');
  });

  it('ends as interrupted when the person stops watching while root is down', async () => {
    const stop = new AbortController();
    const world = following([new Response('down', { status: 503 })], { interrupted: stop.signal, say: () => { stop.abort(new Error('the person stopped watching')); } });
    expect(await world.run).toBe('interrupted');
    expect(world.asked).toHaveLength(1);
  });

  it('says the connection dropped when root sends nothing for four of its beats, and follows again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const chart = event({ install: install('installing', { stage: 'chart', title: 'Installing Koala\'s chart' }) });
    const world = following([(signal) => heldOpen(chart, signal), streamOf(ready)]);
    await vi.advanceTimersByTimeAsync(4 * KOALA_INSTALL_FOLLOW_BEAT_MS - 1);
    expect(world.asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(world.said).toContain(`The connection to root dropped (root sent nothing for ${(4 * KOALA_INSTALL_FOLLOW_BEAT_MS) / 1000} s); following again`);
    await vi.advanceTimersByTimeAsync(1);
    expect(world.asked).toHaveLength(2);
    expect(await world.run).toBe('ready');
  });
});
