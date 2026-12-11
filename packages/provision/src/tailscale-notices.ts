import { reopening, type Reopening } from '@koala/engine-core/reopening';
import type { Judge, Judged, Source } from '@koala/engine-core/until';
import type { Watch } from './informer.js';
import { heardNotice, NOTHING_HEARD, noticeSplitter, readNotice, type TailscaleState } from './tailscale-state.js';

export type FollowTailscale = (args: readonly string[], heard: (chunk: string) => void) => Promise<Watch>;

export const WATCH_IPN: readonly string[] = ['debug', 'watch-ipn', '--initial', '--initial-status'];

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).trim();

const lastSaid = (stderr: string, code: number): string =>
  stderr.split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? `tailscale ${WATCH_IPN.join(' ')} ended with ${code}`;

export function tailscaleNotices(follow: FollowTailscale, reopen: Reopening = reopening()): Source<TailscaleState> {
  return (listener) => {
    let closed = false;
    let watch: Watch | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    const broke = (why: string): void => {
      if (closed) return;
      closed = true;
      watch?.stop();
      listener.broke(why);
    };

    const watching = async (): Promise<void> => {
      let state = NOTHING_HEARD;
      let unreadable: string | undefined;
      const notices = noticeSplitter((text) => {
        if (closed || unreadable) return;
        const read = readNotice(text);
        if ('unreadable' in read) {
          unreadable = read.unreadable;
          watch?.stop();
          return;
        }
        state = heardNotice(state, read.notice);
        reopen.reset();
        listener.change(state);
      });
      watch = await follow(WATCH_IPN, (chunk) => notices.push(chunk));
      if (closed) watch.stop();
      const end = await watch.ended;
      if (closed) return;
      if (unreadable) return broke(unreadable);
      listener.change({ answering: false, why: `Tailscale does not answer yet: ${lastSaid(end.stderr, end.code)}` });
      if (closed) return;
      again = reopen.later(open);
    };

    const open = (): void => {
      again = undefined;
      if (closed) return;
      watching().catch((err: unknown) => broke(messageOf(err)));
    };

    open();
    return {
      close: () => {
        closed = true;
        if (again !== undefined) clearTimeout(again);
        watch?.stop();
      },
    };
  };
}

export const unlessFailed = <R>(judge: (state: TailscaleState, failed: boolean) => Judged<R>, failed: () => Promise<boolean>): Judge<TailscaleState, R> =>
  async (state) => judge(state, !state.answering && await failed());
