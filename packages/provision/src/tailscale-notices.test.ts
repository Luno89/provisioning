import { describe, expect, it } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { Hopeless, until } from '@koala/engine-core/until';
import type { Watch } from './informer.js';
import { tailscaleNotices, unlessFailed, WATCH_IPN, type FollowTailscale } from './tailscale-notices.js';
import { tailscaleAnswers, type TailscaleState } from './tailscale-state.js';

interface FakeWatch {
  args: readonly string[];
  say(notice: object): void;
  raw(text: string): void;
  end(code: number, stderr?: string): void;
  stopped: boolean;
}

interface FakeTailscale {
  follow: FollowTailscale;
  watched: FakeWatch[];
  opened(nth: number): Promise<FakeWatch>;
}

function fakeTailscale(refused?: Error): FakeTailscale {
  const watched: FakeWatch[] = [];
  const waiting = new Map<number, (watch: FakeWatch) => void>();
  return {
    watched,
    follow: async (args, heard): Promise<Watch> => {
      let ended: (end: { code: number; stderr: string }) => void = () => undefined;
      const promised = new Promise<{ code: number; stderr: string }>((resolve, reject) => {
        ended = resolve;
        if (refused) reject(refused);
      });
      const one: FakeWatch = { args, stopped: false, say: (notice) => heard(`${JSON.stringify(notice, null, '\t')}\n`), raw: heard, end: (code, stderr = '') => ended({ code, stderr }) };
      watched.push(one);
      waiting.get(watched.length)?.(one);
      return { stop: () => { one.stopped = true; ended({ code: 137, stderr: '' }); }, ended: promised };
    },
    opened: (nth) => (watched[nth - 1] ? Promise.resolve(watched[nth - 1]!) : new Promise((resolve) => { waiting.set(nth, resolve); })),
  };
}

const heldReopening = (): Reopening & { held: Array<() => void>; resets: number; asked(nth: number): Promise<() => void> } => {
  const waiting = new Map<number, (run: () => void) => void>();
  const reopen = {
    held: [] as Array<() => void>,
    resets: 0,
    seconds: 5,
    take: () => 5000,
    later: (run: () => void) => {
      reopen.held.push(run);
      waiting.get(reopen.held.length)?.(run);
      return setTimeout(() => undefined, 0);
    },
    asked: (nth: number) => (reopen.held[nth - 1] ? Promise.resolve(reopen.held[nth - 1]!) : new Promise<() => void>((resolve) => { waiting.set(nth, resolve); })),
    after: (): never => { throw new Error('the notices open again through later()'); },
    reset: () => { reopen.resets += 1; },
  };
  return reopen;
};

const kept = (states: TailscaleState[]) => (state: TailscaleState) => {
  states.push(state);
  return state.answering && state.backend === 'Running' ? { done: state } : { waiting: state.answering ? state.backend : state.why };
};

describe('Tailscale\'s notices as a source', () => {
  it('watches the bus from its current state and says each change, until the judge is done, then stops watching', async () => {
    const tailscale = fakeTailscale();
    const seen: TailscaleState[] = [];
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, heldReopening()), kept(seen));
    const watch = await tailscale.opened(1);
    expect(watch.args).toEqual(WATCH_IPN);
    expect(WATCH_IPN).toEqual(['debug', 'watch-ipn', '--initial', '--initial-status']);
    watch.say({ State: 5, InitialStatus: { BackendState: 'Starting', Self: {} } });
    watch.say({ SelfChange: { Addresses: ['100.64.0.7/32'], Online: true } });
    watch.say({ State: 6 });
    expect(await done).toEqual({ answering: true, backend: 'Running', addresses: ['100.64.0.7'], online: true });
    expect(seen.map((state) => (state.answering ? state.backend : 'silent'))).toEqual(['Starting', 'Starting', 'Running']);
    expect(watch.stopped).toBe(true);
  });

  it('says Tailscale does not answer while the watch fails, opens it again through the backoff, and starts over from the next first notice', async () => {
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const seen: TailscaleState[] = [];
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, reopen), kept(seen));
    (await tailscale.opened(1)).end(1, 'Connected.\nfailed to connect to local tailscaled; it doesn\'t appear to be running\n');
    const again = await reopen.asked(1);
    expect(seen).toEqual([{ answering: false, why: 'Tailscale does not answer yet: failed to connect to local tailscaled; it doesn\'t appear to be running' }]);
    again();
    const second = await tailscale.opened(2);
    second.say({ State: 6, InitialStatus: { BackendState: 'Running', Self: { TailscaleIPs: ['100.64.0.7'], Online: true } } });
    expect(await done).toMatchObject({ backend: 'Running', addresses: ['100.64.0.7'] });
    expect(reopen.resets).toBe(1);
  });

  it('asks whether tailscaled failed only while it does not answer, ends hopeless when it did, and opens nothing after', async () => {
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const asked: boolean[] = [];
    let failed = false;
    let checked = 0;
    const ended = until('Tailscale to answer', tailscaleNotices(tailscale.follow, reopen), unlessFailed((state, hasFailed) => {
      asked.push(hasFailed);
      return state.answering && state.backend === 'Running' ? { done: true } : tailscaleAnswers(state.answering ? { answering: false, why: state.backend } : state, hasFailed);
    }, async () => {
      checked += 1;
      return failed;
    }));
    const first = await tailscale.opened(1);
    first.say({ State: 5 });
    first.end(1, 'failed to connect to local tailscaled');
    (await reopen.asked(1))();
    failed = true;
    (await tailscale.opened(2)).end(1, '');
    await expect(ended).rejects.toThrow(new Hopeless('Tailscale to answer: tailscaled failed to start: journalctl -u tailscaled says why'));
    expect(asked).toEqual([false, false, true]);
    expect(checked).toBe(2);
    for (const run of reopen.held) run();
    expect(tailscale.watched).toHaveLength(2);
  });

  it('breaks when tailscale cannot be run at all, or prints what Koala cannot read', async () => {
    const missing = fakeTailscale(new Error('tailscale could not start: spawn tailscale ENOENT'));
    await expect(until('Tailscale to answer', tailscaleNotices(missing.follow, heldReopening()), (state) => tailscaleAnswers(state, false))).rejects.toThrow('Tailscale to answer: tailscale could not start: spawn tailscale ENOENT');
    const unreadable = fakeTailscale();
    const reopen = heldReopening();
    const broken = until('Tailscale running', tailscaleNotices(unreadable.follow, reopen), kept([]));
    const opened = await unreadable.opened(1);
    opened.say({ State: 5 });
    opened.raw('{\n\t"State": 6,\n}\n');
    await expect(broken).rejects.toThrow(/^Tailscale running: Tailscale printed a notice Koala could not read: /);
    expect(opened.stopped).toBe(true);
    expect(reopen.held).toHaveLength(0);
  });
});
