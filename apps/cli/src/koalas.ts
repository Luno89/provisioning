import { saveCliConfig, type CliConfig } from './cli-config.js';
import { changingSignIn, clientOf, fromKoala, fromRoot, savedSignIn, signedIn, type CliIo, type Sending } from './signed-in.js';

export interface ReachedKoala {
  id: string;
  yours: boolean;
  address?: string | undefined;
  sharedBy?: string | undefined;
  projects: string[];
  notReady?: string | undefined;
  offline?: { since?: string | undefined } | undefined;
}

interface OwnKoala {
  instance: { id: string; url?: string; status: string; detail?: string; watch?: { reach?: { reachable: boolean; unreachableSince?: string } } } | null;
}

interface SharedProjects {
  projects: Array<{ instanceId: string; name: string; ownerEmail: string; open: boolean; offlineSince?: string; koalaAddress?: string }>;
}

const ownOf = ({ instance }: OwnKoala): ReachedKoala[] => {
  if (!instance) return [];
  const reach = instance.watch?.reach;
  return [{
    id: instance.id, yours: true, projects: [],
    ...(instance.url ? { address: instance.url } : { notReady: instance.detail ?? instance.status }),
    ...(reach?.reachable === false ? { offline: { since: reach.unreachableSince } } : {}),
  }];
};

const sharedOf = ({ projects }: SharedProjects): ReachedKoala[] => {
  const byKoala = Map.groupBy(projects, (project) => project.instanceId);
  return [...byKoala].map(([id, on]) => {
    const [{ koalaAddress, ownerEmail, open, offlineSince }] = on as [SharedProjects['projects'][number]];
    return {
      id, yours: false, sharedBy: ownerEmail, projects: on.map((project) => project.name),
      ...(koalaAddress ? { address: koalaAddress } : {}),
      ...(open ? {} : { offline: { since: offlineSince } }),
    };
  });
};

export async function koalasOf(io: CliIo, config: CliConfig): Promise<ReachedKoala[]> {
  const [own, shared] = await Promise.all([fromRoot<OwnKoala>(io, config, '/instances/mine'), fromRoot<SharedProjects>(io, config, '/people/projects')]);
  return [...ownOf(own), ...sharedOf(shared)];
}

const hostOf = (address: string): string | undefined => {
  const url = address.includes('://') ? address : `https://${address}`;
  return URL.canParse(url) ? new URL(url).host : undefined;
};

const at = (koalas: readonly ReachedKoala[], address: string): ReachedKoala => {
  const host = hostOf(address);
  const found = koalas.find((koala) => koala.address !== undefined && hostOf(koala.address) === host);
  if (!found) throw new Error(`no Koala at ${address} is yours or shared with you; koala use lists the ones that are`);
  return found;
};

export function chosenAmong(koalas: readonly ReachedKoala[], chosen: string | undefined): ReachedKoala | undefined {
  return chosen === undefined ? koalas.find((koala) => koala.yours) : koalas.find((koala) => koala.id === chosen);
}

export async function actedOn(io: CliIo, address?: string | undefined): Promise<{ config: CliConfig; koala: ReachedKoala & { address: string } }> {
  const config = await signedIn(io);
  const koalas = await koalasOf(io, config);
  const koala = address === undefined ? chosenAmong(koalas, config.koalaId) : at(koalas, address);
  if (!koala) throw new Error(config.koalaId ? 'the Koala you chose is no longer yours or shared with you; choose another with koala use' : 'you have no Koala of your own; choose one shared with you with koala use');
  if (!koala.address) throw new Error(`that Koala has no address yet: ${koala.notReady ?? 'its owner has not finished setting it up'}`);
  return { config, koala: { ...koala, address: koala.address } };
}

export type Asks = <T>(route: string, sending?: Sending) => Promise<T>;

export async function koalaAsked(io: CliIo, address?: string | undefined): Promise<{ koala: ReachedKoala; ask: Asks }> {
  const { config, koala } = await actedOn(io, address);
  const token = await clientOf(io, config.rootUrl).koalaToken(config.accessToken, koala.id);
  return { koala, ask: (route, sending) => fromKoala(io, koala.address, token, route, sending) };
}

export async function chooseKoala(io: CliIo, address: string): Promise<ReachedKoala> {
  const koala = at(await koalasOf(io, await signedIn(io)), address);
  await changingSignIn(io, async () => saveCliConfig(io.folder, { ...await savedSignIn(io), koalaId: koala.id }));
  return koala;
}

export function koalaLine(koala: ReachedKoala): string {
  const whose = koala.yours ? 'yours' : `shared by ${koala.sharedBy}: ${koala.projects.join(', ')}`;
  const notReady = koala.notReady ? `, not set up yet: ${koala.notReady}` : '';
  const offline = koala.offline ? `, offline${koala.offline.since ? ` since ${koala.offline.since}` : ''}` : '';
  return `${koala.address ?? 'no address yet'}  ${whose}${notReady}${offline}`;
}

export const koalaLines = (koalas: readonly ReachedKoala[], chosen: string | undefined): string[] => {
  const current = chosenAmong(koalas, chosen);
  return koalas.length ? koalas.map((koala) => `${koala === current ? '*' : ' '} ${koalaLine(koala)}`) : ['You have no Koala yet, and none is shared with you.'];
};
