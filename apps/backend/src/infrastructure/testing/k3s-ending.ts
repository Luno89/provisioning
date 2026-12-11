import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ignore } from '@koala/engine-core/failures';
import type { Source } from '@koala/engine-core/until';
import type { Followed } from '@koala/engine-core/processes';
import { localCommands } from '@koala/provision';
import { k3sContainer, type K3sPlace } from '@koala/environments/testing';
import { untilFileSays } from '@koala/environments/testing/watch-file';
import { nodeStreams } from '../../platform/index.js';

const quiet = { line: () => undefined };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const k3sEndedFile = (place: K3sPlace): string => join(place.folder, 'ended');

export const k3sEndOf = (place: K3sPlace): string | undefined => {
  const file = k3sEndedFile(place);
  return existsSync(file) ? readFileSync(file, 'utf8').trim() || undefined : undefined;
};

export function publishK3sEnd(place: K3sPlace, why: string): void {
  const file = k3sEndedFile(place);
  if (existsSync(file)) return;
  const writing = `${file}.${process.pid}`;
  writeFileSync(writing, `${why}\n`);
  renameSync(writing, file);
}

export function watchK3sEnd(place: K3sPlace): { stop(): void } {
  let over = false;
  let events: Followed | undefined;
  const ended = (why: string): void => {
    if (over) return;
    over = true;
    events?.stop();
    publishK3sEnd(place, why);
  };
  events = nodeStreams.follow({ command: 'docker', args: ['events', '--filter', `container=${place.name}`, '--filter', 'event=die', '--filter', 'event=destroy', '--format', '{{.Action}}'] }, (chunk) => {
    const action = chunk.trim().split('\n')[0];
    if (action) ended(`k3s's container ${place.name} said ${action}`);
  });
  void events.ended.then(({ code, stderr }) => ended(`docker events for k3s's container ${place.name} ended with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
  void k3sContainer(place).ended({ commands: localCommands(process.env) }, quiet).then((why) => { if (why) ended(why); }, (err: unknown) => ended(messageOf(err)));
  return { stop: () => { over = true; events?.stop(); } };
}

export const k3sEnding = (place: K3sPlace): Source<never> => (listener) => {
  let closed = false;
  let release = (_why: string): void => undefined;
  const over = new Promise<string>((resolve) => { release = resolve; });
  void untilFileSays(k3sEndedFile(place), /\S/, over).then((why) => { if (!closed) { closed = true; listener.broke(why.trim()); } }, ignore('the watch rejects only once its wait was closed, and a closed wait hears nothing more'));
  return { close: () => { closed = true; release('the wait it would end is over'); } };
};
