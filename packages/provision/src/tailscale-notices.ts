import { existsSync, watch as watchFolder, type FSWatcher } from 'node:fs';
import { basename, dirname, relative, sep } from 'node:path';
import { reopening, type Reopening } from '@koala/engine-core/reopening';
import type { Source } from '@koala/engine-core/until';
import type { Watch } from './informer.js';
import { heardNotice, NOTHING_HEARD, noticeSplitter, readNotice } from './tailscale-state.js';
import type { TailscaleState } from './tailscale-state.js';

export type FollowTailscale = (args: readonly string[], heard: (chunk: string) => void) => Promise<Watch>;

export const WATCH_IPN: readonly string[] = ['debug', 'watch-ipn', '--initial', '--initial-status'];

export const TAILSCALE_SOCKET = '/var/run/tailscale/tailscaled.sock';

export type TailscaledState = { gone: string } | { active: boolean };

export interface Tailscaled {
  socket: string;
  state(): Promise<TailscaledState>;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).trim();

const lastSaid = (stderr: string, code: number): string =>
  stderr.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? `tailscale ${WATCH_IPN.join(' ')} ended with ${code}`;

const NOT_OPERATOR = /access denied|permission denied|operator/i;

const endedBeforeSaying = (last: string): string => (NOT_OPERATOR.test(last)
  ? `this user is not Tailscale's operator, so it may not follow Tailscale's bus, which does not change by itself: run the command from My Machines again, which makes it so (${last})`
  : `Tailscale's bus ended before it said anything while tailscaled runs and its socket is there, which does not change by itself (${last})`);

const nearestFolder = (path: string): string => {
  let at = dirname(path);
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return at;
};

const nextOnTheWay = (folder: string, socket: string): string => relative(folder, socket).split(sep)[0] ?? basename(socket);

export function tailscaleNotices(follow: FollowTailscale, tailscaled: Tailscaled, reopen: Reopening = reopening()): Source<TailscaleState> {
  const { socket } = tailscaled;
  return (listener) => {
    let closed = false;
    let following = false;
    let watch: Watch | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let folder: FSWatcher | undefined;
    const stopAgain = (): void => {
      if (again !== undefined) clearTimeout(again);
      again = undefined;
    };
    const unwatchFolder = (): void => {
      folder?.close();
      folder = undefined;
    };
    const close = (): void => {
      closed = true;
      stopAgain();
      unwatchFolder();
      watch?.stop();
    };
    const broke = (why: string): void => {
      if (closed) return;
      close();
      listener.broke(why);
    };

    const watchForSocket = (): void => {
      unwatchFolder();
      const at = nearestFolder(socket);
      const next = nextOnTheWay(at, socket);
      folder = watchFolder(at, (_event, name) => {
        if (closed || following || (name !== null && name !== next)) return;
        if (existsSync(socket)) open();
        else if (nearestFolder(socket) !== at) deeper();
      });
      folder.on('error', (err) => broke(`${at} could not be watched for tailscaled's socket: ${err.message}`));
    };

    const deeper = (): void => {
      watchForSocket();
      if (existsSync(socket)) open();
    };

    const watchEnded = async (said: boolean, last: string): Promise<void> => {
      watchForSocket();
      let state: TailscaledState;
      try {
        state = await tailscaled.state();
      } catch (err) {
        return broke(`whether tailscaled is gone could not be read: ${messageOf(err)} (Tailscale's bus said: ${last})`);
      }
      if (closed || following) return;
      if ('gone' in state) return broke(`${state.gone} (Tailscale's bus said: ${last})`);
      const there = existsSync(socket);
      if (state.active && there && !said) return broke(endedBeforeSaying(last));
      listener.change({
        answering: false,
        why: state.active && there ? `Tailscale does not answer yet: ${last}` : `tailscaled does not take connections at ${socket} yet, so this waits for it to make its socket again (${last})`,
      });
      if (closed || following || !there) return;
      again = reopen.later(open);
    };

    const watching = async (): Promise<void> => {
      let state = NOTHING_HEARD;
      let unreadable: string | undefined;
      let said = false;
      const notices = noticeSplitter((text) => {
        if (closed || unreadable) return;
        const read = readNotice(text);
        if ('unreadable' in read) {
          unreadable = read.unreadable;
          watch?.stop();
          return;
        }
        said = true;
        state = heardNotice(state, read.notice);
        reopen.reset();
        listener.change(state);
      });
      watch = await follow(WATCH_IPN, (chunk) => notices.push(chunk));
      if (closed) watch.stop();
      const end = await watch.ended;
      following = false;
      if (closed) return;
      if (unreadable) return broke(unreadable);
      await watchEnded(said, lastSaid(end.stderr, end.code));
    };

    function open(): void {
      stopAgain();
      unwatchFolder();
      if (closed || following) return;
      following = true;
      watching().catch((err: unknown) => broke(messageOf(err)));
    }

    open();
    return { close };
  };
}
