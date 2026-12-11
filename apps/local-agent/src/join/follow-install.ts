import { failureOf, statusFailure, stillDown } from '@koala/engine-core/failures';
import { KOALA_INSTALL_FOLLOW_BEAT_MS, KOALA_INSTALL_FOLLOW_PATH, KOALA_INSTALL_FOLLOW_STOPPED, koalaInstallFollowedOf, koalaInstallStoppedOf, type KoalaInstallFollowed } from '@koala/engine-core/koala-install';
import { reopening, untilAnswered, waitOrAbort, type Reopening } from '@koala/engine-core/reopening';
import { Hopeless } from '@koala/provision';
import { reasonOf, rootUrlOf } from '../root-progress.js';

export type FollowEnd = 'none' | 'ready' | 'failed' | 'stopped' | 'interrupted';

export interface InstallFollow {
  rootUrl: string;
  token: () => Promise<string>;
  fetch: typeof fetch;
  say(line: string): void;
  section(title: string): void;
  interrupted: AbortSignal;
  reopening?: Reopening | undefined;
}

const QUIET_BEATS = 4;

const PUTTING = 'Putting Koala on this machine';

class Dropped extends Error {}

interface SseEvent {
  kind: string;
  data: string;
}

function eventsOf(text: string): { events: SseEvent[]; rest: string } {
  const blocks = text.replace(/\r\n/g, '\n').split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: SseEvent[] = [];
  for (const block of blocks) {
    let kind = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':') || line === '') continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') kind = value;
      if (field === 'data') data.push(value);
    }
    if (data.length > 0) events.push({ kind, data: data.join('\n') });
  }
  return { events, rest };
}

const parsed = (data: string): unknown => {
  try {
    return JSON.parse(data) as unknown;
  } catch (err) {
    throw new Hopeless(`root sent what is not an install's progress: ${(err as Error).message}`);
  }
};

export async function followInstall(follow: InstallFollow): Promise<FollowEnd> {
  const said = { section: false, title: undefined as string | undefined, line: undefined as string | undefined };
  let connected = false;
  const show = (followed: KoalaInstallFollowed): FollowEnd | undefined => {
    const { install } = followed;
    if (!said.section) {
      follow.section(PUTTING);
      said.section = true;
    }
    if (install.state === 'ready') {
      follow.say(followed.url ? `Koala is ready at ${followed.url}` : 'Koala is ready; My Machines shows where it answers');
      return 'ready';
    }
    if (install.state === 'failed') {
      follow.say(`${PUTTING} stopped${install.title ? ` at ${install.title}` : ''}: ${install.why ?? 'root gave no reason'}`);
      return 'failed';
    }
    if (install.title && install.title !== said.title) {
      follow.say(install.title);
      said.title = install.title;
      said.line = undefined;
    }
    if (install.line && install.line !== said.line) {
      follow.say(`  ${install.line}`);
      said.line = install.line;
    }
    return undefined;
  };

  let quiet = new AbortController();
  let quietTimer: NodeJS.Timeout | undefined;
  const heard = (): void => {
    clearTimeout(quietTimer);
    const mine = quiet;
    quietTimer = setTimeout(() => { mine.abort(new Dropped(`root sent nothing for ${(QUIET_BEATS * KOALA_INSTALL_FOLLOW_BEAT_MS) / 1000} s`)); }, QUIET_BEATS * KOALA_INSTALL_FOLLOW_BEAT_MS);
  };

  const connect = async (): Promise<Response> => {
    quiet = new AbortController();
    const signal = AbortSignal.any([follow.interrupted, quiet.signal]);
    heard();
    try {
      const response = await follow.fetch(rootUrlOf(follow.rootUrl, KOALA_INSTALL_FOLLOW_PATH), { headers: { authorization: `Bearer ${await follow.token()}`, accept: 'text/event-stream' }, signal });
      if (response.status === 204 || (response.status === 200 && response.body)) return response;
      const text = (await response.text()).trim();
      if (statusFailure(response.status).kind === 'temporary') {
        clearTimeout(quietTimer);
        return response;
      }
      throw new Hopeless(`root would not say how putting Koala on this machine goes (${response.status}): ${text}`);
    } catch (err) {
      clearTimeout(quietTimer);
      if (follow.interrupted.aborted || err instanceof Hopeless) throw err;
      if (quiet.signal.aborted) throw stillDown(reasonOf(quiet.signal.reason));
      if (failureOf(err).kind === 'final') throw new Hopeless(`root could not be asked how putting Koala on this machine goes: ${reasonOf(err)}`, { cause: err });
      throw err;
    }
  };

  const read = async (response: Response): Promise<FollowEnd | Dropped> => {
    const decoder = new TextDecoder();
    let pending = '';
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        heard();
        const chunkRead = eventsOf(pending + decoder.decode(chunk, { stream: true }));
        pending = chunkRead.rest;
        for (const event of chunkRead.events) {
          if (event.kind === KOALA_INSTALL_FOLLOW_STOPPED) {
            const stopped = koalaInstallStoppedOf(parsed(event.data));
            if (!stopped.ok) throw new Hopeless(`root sent what is not a reason: ${stopped.problem}`);
            follow.say(stopped.why);
            return 'stopped';
          }
          const followed = koalaInstallFollowedOf(parsed(event.data));
          if (!followed.ok) throw new Hopeless(`root sent what is not an install's progress: ${followed.problem}`);
          const end = show(followed.value);
          if (end) return end;
        }
      }
    } catch (err) {
      if (err instanceof Hopeless) throw err;
      return new Dropped(reasonOf(quiet.signal.aborted ? quiet.signal.reason : err));
    } finally {
      clearTimeout(quietTimer);
    }
    return new Dropped('root closed the connection before the install ended');
  };

  const wait = follow.reopening ?? reopening();
  const waiting = (why: string): void => { follow.say(`root cannot be reached yet (${why}); following again`); };
  for (;;) {
    if (follow.interrupted.aborted) return 'interrupted';
    let response: Response;
    try {
      response = await untilAnswered(connect, wait, waiting, follow.interrupted);
    } catch (err) {
      if (follow.interrupted.aborted) return 'interrupted';
      throw err;
    }
    if (response.status === 204) return 'none';
    connected = true;
    const ended = await read(response);
    if (typeof ended === 'string') return ended;
    if (follow.interrupted.aborted) return 'interrupted';
    if (connected) follow.say(`The connection to root dropped (${ended.message}); following again`);
    connected = false;
    try {
      await waitOrAbort(wait, follow.interrupted);
    } catch (err) {
      if (follow.interrupted.aborted) return 'interrupted';
      throw err;
    }
  }
}
