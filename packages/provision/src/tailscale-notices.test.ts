import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, type FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Reopening } from '@koala/engine-core/reopening';
import { Hopeless, until } from '@koala/engine-core/until';
import type { Watch } from './informer.js';
import { tailscaleNotices, WATCH_IPN, type FollowTailscale, type Tailscaled, type TailscaledState } from './tailscale-notices.js';
import { tailscaleAnswers, type TailscaleState } from './tailscale-state.js';

const folderWatches = vi.hoisted(() => {
  const waiting = new Map<string, (watcher: FSWatcher) => void>();
  const made = new Map<string, FSWatcher>();
  return {
    made: (folder: string, watcher: FSWatcher): void => { made.set(folder, watcher); waiting.get(folder)?.(watcher); },
    on: (folder: string): Promise<FSWatcher> => (made.has(folder) ? Promise.resolve(made.get(folder)!) : new Promise((resolve) => { waiting.set(folder, resolve); })),
  };
});

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const watch = ((folder: string, listener: (event: string, name: string | null) => void) => {
    const watcher = fs.watch(folder, listener);
    folderWatches.made(folder, watcher);
    return watcher;
  }) as typeof fs.watch;
  return { ...fs, watch };
});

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

interface FakeTailscaled extends Tailscaled {
  is(state: TailscaledState): void;
  hold(): () => void;
  asked(nth: number): Promise<void>;
}

function fakeTailscaled(socket: string, state: TailscaledState = { active: true }): FakeTailscaled {
  let now = state;
  let held: Promise<void> = Promise.resolve();
  let count = 0;
  const waiting = new Map<number, () => void>();
  return {
    socket,
    state: async () => {
      count += 1;
      waiting.get(count)?.();
      await held;
      return now;
    },
    is: (next) => { now = next; },
    hold: () => {
      let release = (): void => undefined;
      held = new Promise((done) => { release = done; });
      return release;
    },
    asked: (nth) => (count >= nth ? Promise.resolve() : new Promise((resolve) => { waiting.set(nth, resolve); })),
  };
}

const folder = (): string => mkdtempSync(join(tmpdir(), 'koala-tailscaled-'));

const socketThere = (): string => {
  const socket = join(folder(), 'tailscaled.sock');
  writeFileSync(socket, '');
  return socket;
};

const heldReopening = (): Reopening & { held: Array<() => void>; resets: number; asked(nth: number): Promise<() => void> } => {
  const waiting = new Map<number, (run: () => void) => void>();
  const reopen = {
    held: [] as Array<() => void>,
    resets: 0,
    seconds: 5,
    take: () => 5000,
    atLeast: () => undefined,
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

const RUNNING = { State: 6, InitialStatus: { BackendState: 'Running', Self: { TailscaleIPs: ['100.64.0.7'], Online: true } } };

describe('Tailscale\'s notices as a source', () => {
  it('watches the bus from its current state and says each change, until the judge is done, then stops watching', async () => {
    const tailscale = fakeTailscale();
    const seen: TailscaleState[] = [];
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, fakeTailscaled(socketThere()), heldReopening()), kept(seen));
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

  it('follows the bus again through the one backoff, never at once, each time it ends after saying something while tailscaled runs and its socket is there, starting over from the next first notice', async () => {
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const seen: TailscaleState[] = [];
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, fakeTailscaled(socketThere()), reopen), kept(seen));
    for (let round = 1; round <= 3; round += 1) {
      const watch = await tailscale.opened(round);
      watch.say({ State: 2 });
      watch.end(1, 'tailscaled closed the bus as it reloaded its settings\n');
      const again = await reopen.asked(round);
      expect(tailscale.watched).toHaveLength(round);
      expect(seen.at(-1)).toEqual({ answering: false, why: 'Tailscale does not answer yet: tailscaled closed the bus as it reloaded its settings' });
      again();
    }
    (await tailscale.opened(4)).say(RUNNING);
    expect(await done).toMatchObject({ backend: 'Running', addresses: ['100.64.0.7'] });
    expect(reopen.resets).toBe(4);
  });

  it('ends with why when the bus ends before saying anything while tailscaled runs and its socket is there, naming a refusal of this user as not being Tailscale\'s operator', async () => {
    const refusedTo = fakeTailscale();
    const reopen = heldReopening();
    const refused = until('Tailscale to answer', tailscaleNotices(refusedTo.follow, fakeTailscaled(socketThere()), reopen), (state) => tailscaleAnswers(state));
    (await refusedTo.opened(1)).end(1, 'watch ipn bus access denied, must set ipn.NotifyNoPrivateKeys when not running as admin/root or operator\n');
    await expect(refused).rejects.toThrow(new Hopeless('Tailscale to answer: this user is not Tailscale\'s operator, so it may not follow Tailscale\'s bus, which does not change by itself: run the command from My Machines again, which makes it so (watch ipn bus access denied, must set ipn.NotifyNoPrivateKeys when not running as admin/root or operator)'));
    const other = fakeTailscale();
    const ended = until('Tailscale to answer', tailscaleNotices(other.follow, fakeTailscaled(socketThere()), reopen), (state) => tailscaleAnswers(state));
    (await other.opened(1)).end(1, 'unexpected EOF\n');
    await expect(ended).rejects.toThrow(new Hopeless('Tailscale to answer: Tailscale\'s bus ended before it said anything while tailscaled runs and its socket is there, which does not change by itself (unexpected EOF)'));
    expect(reopen.held).toHaveLength(0);
  });

  it('ends with why the moment tailscaled is gone when the bus ends, and opens nothing after', async () => {
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const tailscaled = fakeTailscaled(socketThere());
    const judged: TailscaleState[] = [];
    const ended = until('Tailscale to answer', tailscaleNotices(tailscale.follow, tailscaled, reopen), (state) => {
      judged.push(state);
      return state.answering && state.backend === 'Running' ? { done: true } : { waiting: state.answering ? state.backend : state.why };
    });
    const first = await tailscale.opened(1);
    first.say({ State: 5 });
    first.end(1, 'failed to connect to local tailscaled');
    (await reopen.asked(1))();
    tailscaled.is({ gone: 'tailscaled failed to start: journalctl -u tailscaled says why' });
    (await tailscale.opened(2)).end(1, '');
    await expect(ended).rejects.toThrow(new Hopeless('Tailscale to answer: tailscaled failed to start: journalctl -u tailscaled says why (Tailscale\'s bus said: tailscale debug watch-ipn --initial --initial-status ended with 1)'));
    for (const run of reopen.held) run();
    expect(tailscale.watched).toHaveLength(2);
  });

  it('says tailscaled does not take connections yet while it has no socket, and follows the bus the moment it makes one, without the backoff', async () => {
    const at = folder();
    const socket = join(at, 'run', 'tailscale', 'tailscaled.sock');
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const tailscaled = fakeTailscaled(socket, { active: false });
    const seen: TailscaleState[] = [];
    let toldWaiting: () => void = () => undefined;
    const told = new Promise<void>((resolve) => { toldWaiting = resolve; });
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, tailscaled, reopen), (state) => {
      if (!state.answering) toldWaiting();
      return kept(seen)(state);
    });
    (await tailscale.opened(1)).end(1, 'failed to connect to local tailscaled; it doesn\'t appear to be running\n');
    await told;
    mkdirSync(join(at, 'run', 'tailscale'), { recursive: true });
    writeFileSync(socket, '');
    (await tailscale.opened(2)).say(RUNNING);
    expect(await done).toMatchObject({ backend: 'Running' });
    expect(seen[0]).toEqual({ answering: false, why: `tailscaled does not take connections at ${socket} yet, so this waits for it to make its socket again (failed to connect to local tailscaled; it doesn't appear to be running)` });
    expect(reopen.held).toHaveLength(0);
  });

  it('follows tailscaled making its socket\'s folders one at a time, and follows the bus once the socket is made', async () => {
    const at = folder();
    const socket = join(at, 'run', 'tailscale', 'tailscaled.sock');
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, fakeTailscaled(socket, { active: false }), reopen), kept([]));
    (await tailscale.opened(1)).end(1, 'failed to connect to local tailscaled; it doesn\'t appear to be running\n');
    await folderWatches.on(at);
    mkdirSync(join(at, 'run'));
    await folderWatches.on(join(at, 'run'));
    mkdirSync(join(at, 'run', 'tailscale'));
    await folderWatches.on(join(at, 'run', 'tailscale'));
    writeFileSync(socket, '');
    (await tailscale.opened(2)).say(RUNNING);
    expect(await done).toMatchObject({ backend: 'Running' });
    expect(reopen.held).toHaveLength(0);
  });

  it('ends with why when the folder its socket is made in cannot be watched', async () => {
    const at = folder();
    const tailscale = fakeTailscale();
    const ended = until('Tailscale to answer', tailscaleNotices(tailscale.follow, fakeTailscaled(join(at, 'tailscaled.sock'), { active: false }), heldReopening()), (state) => tailscaleAnswers(state));
    (await tailscale.opened(1)).end(1, 'failed to connect to local tailscaled\n');
    (await folderWatches.on(at)).emit('error', new Error('ENOSPC: System limit for number of file watchers reached'));
    await expect(ended).rejects.toThrow(new Hopeless(`Tailscale to answer: ${at} could not be watched for tailscaled's socket: ENOSPC: System limit for number of file watchers reached`));
    expect(tailscale.watched).toHaveLength(1);
  });

  it('hears tailscaled making its socket again while it is still asked whether tailscaled is gone, so a restart in that moment is followed once', async () => {
    const socket = socketThere();
    const tailscale = fakeTailscale();
    const reopen = heldReopening();
    const tailscaled = fakeTailscaled(socket, { active: false });
    const done = until('Tailscale running', tailscaleNotices(tailscale.follow, tailscaled, reopen), kept([]));
    const release = tailscaled.hold();
    (await tailscale.opened(1)).end(1, 'failed to connect to local tailscaled');
    await tailscaled.asked(1);
    rmSync(socket);
    writeFileSync(socket, '');
    const second = await tailscale.opened(2);
    release();
    second.say(RUNNING);
    expect(await done).toMatchObject({ backend: 'Running' });
    expect(tailscale.watched).toHaveLength(2);
    expect(reopen.held).toHaveLength(0);
  });

  it('breaks when tailscale cannot be run at all, when whether tailscaled is gone cannot be read, or when it prints what Koala cannot read', async () => {
    const missing = fakeTailscale(new Error('tailscale could not start: spawn tailscale ENOENT'));
    await expect(until('Tailscale to answer', tailscaleNotices(missing.follow, fakeTailscaled(socketThere()), heldReopening()), (state) => tailscaleAnswers(state))).rejects.toThrow('Tailscale to answer: tailscale could not start: spawn tailscale ENOENT');
    const unasked = fakeTailscale();
    const daemon = fakeTailscaled(socketThere());
    daemon.state = () => Promise.reject(new Error('systemctl: command not found'));
    const unknown = until('Tailscale to answer', tailscaleNotices(unasked.follow, daemon, heldReopening()), (state) => tailscaleAnswers(state));
    (await unasked.opened(1)).end(1, 'failed to connect to local tailscaled');
    await expect(unknown).rejects.toThrow('Tailscale to answer: whether tailscaled is gone could not be read: systemctl: command not found (Tailscale\'s bus said: failed to connect to local tailscaled)');
    const unreadable = fakeTailscale();
    const reopen = heldReopening();
    const broken = until('Tailscale running', tailscaleNotices(unreadable.follow, fakeTailscaled(socketThere()), reopen), kept([]));
    const opened = await unreadable.opened(1);
    opened.say({ State: 5 });
    opened.raw('{\n\t"State": 6,\n}\n');
    await expect(broken).rejects.toThrow(/^Tailscale running: Tailscale printed a notice Koala could not read: /);
    expect(opened.stopped).toBe(true);
    expect(reopen.held).toHaveLength(0);
  });
});
