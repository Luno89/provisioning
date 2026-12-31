import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync, type Dirent } from 'node:fs';
import path from 'node:path';
import type { Named } from '@koala/engine-core/processes';
import { agentPlaces, fromHome } from './agent-reach.js';
import { cachePlaces, namedLikeASecret, secretPlaces, startupPlaces, type SecretPlace } from './home-places.js';
import { metricsClientFile } from './machine-config.js';
import { isWithin, koalaFolders } from './program-reach.js';

export interface HomeAsked {
  home: string;
  env: Named;
  hides: readonly string[];
}

export interface ReachSaid {
  hidden: string[];
  writable: string[];
}

const NEVER_A_CACHE = ['/boot', '/dev', '/etc', '/proc', '/run', '/sys', '/var/run'];
const LEADS_NOWHERE = new Set(['EACCES', 'ENOENT', 'ENOTDIR']);

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? '';

export function linkOf(file: string): string | undefined {
  try {
    return lstatSync(file).isSymbolicLink() ? readlinkSync(file) : undefined;
  } catch (err) {
    if (LEADS_NOWHERE.has(codeOf(err))) return undefined;
    throw err;
  }
}

export function realOf(file: string): string {
  try {
    return realpathSync(file);
  } catch (err) {
    if (codeOf(err) === 'ELOOP') return file;
    if (!LEADS_NOWHERE.has(codeOf(err))) throw err;
  }
  const link = linkOf(file);
  if (link !== undefined) return realOf(path.resolve(path.dirname(file), link));
  const parent = path.dirname(file);
  return parent === file ? file : path.join(realOf(parent), path.basename(file));
}

export function entriesOf(folder: string): Dirent[] | undefined {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch (err) {
    if (LEADS_NOWHERE.has(codeOf(err))) return undefined;
    throw err;
  }
}

export function asSeen(real: string, home: string): string {
  const realHome = realOf(home);
  return isWithin(realHome, real) ? path.join(home, path.relative(realHome, real)) : real;
}

const plain = (places: readonly string[]): SecretPlace[] => places.map((at) => ({ at, shows: [] }));

function koalaPlaces(env: Named, home: string): string[] {
  const moved = [env['XDG_DATA_HOME'], env['XDG_CONFIG_HOME']].flatMap((folder) => (folder ? [path.join(folder, 'koala')] : []));
  const settings = env['KOALA_MACHINE_CONFIG'];
  return [...koalaFolders(home), ...moved, ...(settings ? [settings, metricsClientFile(settings)] : [])];
}

function linkedFrom({ at }: SecretPlace, home: string): string[] {
  return (entriesOf(at) ?? [])
    .filter((entry) => entry.isSymbolicLink())
    .map((entry) => asSeen(realOf(path.join(at, entry.name)), home))
    .filter((target) => isWithin(home, target) && !isWithin(target, home));
}

const atItsTop = (home: string): string[] => (entriesOf(home) ?? []).filter((entry) => !entry.isDirectory() && namedLikeASecret(entry.name)).map((entry) => path.join(home, entry.name));

export const personHides = ({ home, hides }: Pick<HomeAsked, 'home' | 'hides'>): string[] => hides.map((folder) => path.resolve(home, fromHome(folder, home)));

export function hiddenByPerson(file: string, asked: Pick<HomeAsked, 'home' | 'hides'>): string | undefined {
  const { home } = asked;
  const real = asSeen(realOf(file), home);
  return personHides(asked).find((folder) => {
    const hidden = asSeen(realOf(folder), home);
    return !isWithin(hidden, home) && isWithin(hidden, real);
  });
}

export const hiddenSaid = (folder: string): string => `is in ${folder}, which you hid on this machine under Machines`;

export function hiddenPlaces(asked: HomeAsked): SecretPlace[] {
  const { home, env } = asked;
  const secrets = secretPlaces(env, home);
  const all = [
    ...secrets,
    ...plain([...secrets.flatMap((place) => linkedFrom(place, home)), ...agentPlaces(env, home), ...koalaPlaces(env, home), ...atItsTop(home), ...personHides(asked)]),
  ];
  const found = new Map<string, readonly string[]>();
  for (const { at, shows } of all) {
    for (const one of new Set([at, asSeen(realOf(at), home)])) {
      const already = found.get(one);
      found.set(one, already === undefined ? shows : already.filter((name) => shows.includes(name)));
    }
  }
  return [...found].map(([at, shows]) => ({ at, shows }));
}

const isFolder = (folder: string): boolean => existsSync(folder) && statSync(folder).isDirectory();

export const searchedFolders =(env: Named): string[] => (env['PATH'] ?? '').split(path.delimiter).filter((folder) => path.isAbsolute(folder));

export function writablePlaces(asked: HomeAsked, hidden: readonly SecretPlace[] = hiddenPlaces(asked)): string[] {
  const { home, env } = asked;
  const hiddenAt = hidden.map(({ at }) => at);
  const kept = [home, ...koalaFolders(home), ...searchedFolders(env), ...startupPlaces(env, home), ...NEVER_A_CACHE, ...hiddenAt];
  const never = [...new Set(kept.flatMap((one) => [one, realOf(one)]))];
  const outOfBounds = [...hiddenAt, ...NEVER_A_CACHE];
  return cachePlaces(env, home).filter((cache) => {
    if (!isFolder(cache)) return false;
    const ways = [cache, realOf(cache), asSeen(realOf(cache), home)];
    return !ways.some((way) => never.some((one) => isWithin(way, one)) || outOfBounds.some((one) => isWithin(one, way)));
  });
}

const shortened = (place: string, home: string): string => (isWithin(home, place) ? path.join('~', path.relative(home, place)) : place);

export function reachSaid(asked: HomeAsked): ReachSaid {
  const { home } = asked;
  const hidden = hiddenPlaces(asked);
  const chosen = new Set(personHides(asked));
  return {
    hidden: hidden
      .filter(({ at }) => chosen.has(at) || existsSync(at) || linkOf(at) !== undefined)
      .map(({ at, shows }) => (shows.length > 0 ? `${shortened(at, home)}, except ${shows.slice(0, -1).join(', ')} and ${shows.at(-1)}` : shortened(at, home)))
      .sort(),
    writable: writablePlaces(asked, hidden).map((place) => shortened(place, home)).sort(),
  };
}
