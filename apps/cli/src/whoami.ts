import { koalaLines, koalasOf } from './koalas.js';
import type { Answer } from './commands/command.js';
import { fromRoot, signedIn, type CliIo } from './signed-in.js';

export async function whoami(io: CliIo): Promise<Answer> {
  const config = await signedIn(io);
  const koalas = await koalasOf(io, config);
  return {
    record: { person: config.person, rootUrl: config.rootUrl, koalas },
    lines: [`${config.person.email}, signed in at ${config.rootUrl}`, ...koalaLines(koalas, config.koalaId)],
  };
}

interface Machine {
  id: string;
  name: string;
  os?: string;
  online: boolean;
  holdsKoala: boolean;
  lastSeenAt?: string;
}

const machineLine = ({ name, os, online, holdsKoala, lastSeenAt }: Machine): string => {
  const state = online ? 'online' : lastSeenAt ? `offline since ${lastSeenAt}` : 'offline, never seen';
  return `${name}  ${os ?? 'has not said what it runs'}  ${state}${holdsKoala ? ', your Koala runs here' : ''}`;
};

export async function machines(io: CliIo): Promise<Answer> {
  const config = await signedIn(io);
  const held = (await fromRoot<{ machines: Machine[] }>(io, config, '/my-machines')).machines;
  return {
    record: held.map(({ id, name, os, online, holdsKoala, lastSeenAt }) => ({ id, name, os, online, holdsKoala, lastSeenAt })),
    lines: held.length ? held.map(machineLine) : [`You have no machines yet; add one at ${config.rootUrl}`],
  };
}
