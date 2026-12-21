import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ignore } from '@koala/engine-core/failures';
import type { Source } from '@koala/engine-core/until';
import type { Followed } from '@koala/engine-core/processes';
import { localCommands } from '@koala/provision';
import { k3sContainer, k3sRoomInRam, type K3sPlace, type K3sRoom } from '@koala/environments/testing';
import { untilFileSays } from '@koala/environments/testing/watch-file';
import { nodeStreams } from '../../platform/index.js';
import { clusterAccessOfKubeconfig } from '../services/ClusterAccess.js';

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

const MIB = 1024 ** 2;

const DISK_PRESSURE = 'jsonpath={.status.conditions[?(@.type=="DiskPressure")].status}{"\\n"}';

export const shortOfRoom = (name: string, rooms: readonly K3sRoom[]): string =>
  `k3s's node in ${name} is short of room in RAM: ${rooms.map(({ path, bytes, used }) => `${path} holds ${Math.round(used / MIB)} of its ${Math.round(bytes / MIB)} MiB`).join(', ')}; the layer outgrew K3S_IN_RAM in packages/environments/testing/k3s-container.ts`;

export function watchK3sEnd(place: K3sPlace, admin: string): { stop(): void } {
  let over = false;
  let events: Followed | undefined;
  let pressure: Followed | undefined;
  const commands = localCommands(process.env);
  const ended = (why: string): void => {
    if (over) return;
    over = true;
    events?.stop();
    pressure?.stop();
    publishK3sEnd(place, why);
  };
  const { access, target } = clusterAccessOfKubeconfig(admin, place.name);
  let heard = '';
  const followPressure = (): void => {
    void access.follow(target, ['get', 'nodes', '--watch', '-o', DISK_PRESSURE], (chunk) => {
      const lines = `${heard}${chunk}`.split('\n');
      heard = lines.pop() ?? '';
      if (lines.includes('True')) void k3sRoomInRam(place, commands).then((rooms) => ended(shortOfRoom(place.name, rooms)), (err: unknown) => ended(messageOf(err)));
    }).then((followed) => {
      if (over) {
        followed.stop();
        return;
      }
      pressure = followed;
      void followed.ended.then(({ code, stderr }) => {
        if (over) return;
        if (code === 0) followPressure();
        else ended(`the watch on the node of k3s's container ${place.name} ended with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
      });
    }, (err: unknown) => ended(messageOf(err)));
  };
  followPressure();
  events = nodeStreams.follow({ command: 'docker', args: ['events', '--filter', `container=${place.name}`, '--filter', 'event=die', '--filter', 'event=destroy', '--format', '{{.Action}}'] }, (chunk) => {
    const action = chunk.trim().split('\n')[0];
    if (action) ended(`k3s's container ${place.name} said ${action}`);
  });
  void events.ended.then(({ code, stderr }) => ended(`docker events for k3s's container ${place.name} ended with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
  void k3sContainer(place).ended({ commands }, quiet).then((why) => { if (why) ended(why); }, (err: unknown) => ended(messageOf(err)));
  return { stop: () => { over = true; events?.stop(); pressure?.stop(); } };
}

export const k3sEnding = (place: K3sPlace): Source<never> => (listener) => {
  let closed = false;
  let release = (_why: string): void => undefined;
  const over = new Promise<string>((resolve) => { release = resolve; });
  void untilFileSays(k3sEndedFile(place), /\S/, over).then((why) => { if (!closed) { closed = true; listener.broke(why.trim()); } }, ignore('the watch rejects only once its wait was closed, and a closed wait hears nothing more'));
  return { close: () => { closed = true; release('the wait it would end is over'); } };
};
