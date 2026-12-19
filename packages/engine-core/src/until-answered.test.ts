import { describe, expect, it, vi } from 'vitest';
import { reopening, untilAnswered } from './reopening.js';

const lost = (): Error => Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3002'), { code: 'ECONNREFUSED' }) });

describe('asking a dependency until it answers', () => {
  it('waits out a lost connection and a busy answer, saying why each time, and hands back the answer it gets', async () => {
    const answers: Array<() => Promise<Response>> = [
      async () => { throw lost(); },
      async () => new Response('busy', { status: 503 }),
      async () => new Response('ok', { status: 200 }),
    ];
    const heard: string[] = [];
    const answer = await untilAnswered(() => answers.shift()!(), reopening(1), (why, seconds) => heard.push(`${why} / ${seconds}`));
    expect(answer.status).toBe(200);
    expect(heard).toEqual(['it refused the connection (ECONNREFUSED) / 0', 'it answered 503 / 0']);
  });

  it('waits as long as a busy service asks before asking it again, saying so', async () => {
    const answers: Array<() => Promise<Response>> = [
      async () => new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }),
      async () => new Response('ok', { status: 200 }),
    ];
    const heard: string[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked = untilAnswered(() => answers.shift()!(), reopening(1), (why, seconds) => heard.push(`${why} / ${seconds}`));
      await vi.advanceTimersByTimeAsync(6_999);
      expect(answers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await asked).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
    expect(heard).toEqual(['it is busy and answered 429, asking to be asked again after 7 / 7']);
  });

  it('hands back a refusal for the caller to say, and throws a failure that will not change', async () => {
    expect((await untilAnswered(async () => new Response('no such instance', { status: 401 }), reopening(1), () => undefined)).status).toBe(401);
    await expect(untilAnswered(async () => { throw new Error('the request was malformed'); }, reopening(1), () => undefined)).rejects.toThrow('the request was malformed');
  });

  it('stops waiting as soon as its signal aborts, and removes its abort listener after each retry', async () => {
    const controller = new AbortController();
    let listeners = 0;
    const add = controller.signal.addEventListener.bind(controller.signal);
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
      if (args[0] === 'abort') listeners += 1;
      add(...args);
    }) as typeof controller.signal.addEventListener;
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      if (args[0] === 'abort') listeners -= 1;
      remove(...args);
    }) as typeof controller.signal.removeEventListener;

    let calls = 0;
    const ok = await untilAnswered(async () => (++calls < 4 ? new Response('busy', { status: 503 }) : new Response('ok', { status: 200 })), reopening(1), () => undefined, controller.signal);
    expect(ok.status).toBe(200);
    expect(listeners).toBe(0);

    const pending = untilAnswered(async () => new Response('busy', { status: 503 }), reopening(60_000), () => undefined, controller.signal);
    controller.abort(new Error('stopped'));
    await expect(pending).rejects.toThrow('stopped');
  });
});
