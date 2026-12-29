import { existsSync, readlinkSync, statSync, type Dirent } from 'node:fs';
import path from 'node:path';
import { cachePlaces, named, type SecretPlace } from './home-places.js';
import { asSeen, entriesOf, linkOf, realOf, type HomeAsked } from './home-reach.js';
import { isWithin, SYSTEM_FOLDERS } from './program-reach.js';

export interface HomeView {
  args: string[];
  sees(file: string): boolean;
  placed(target: string): string;
  linked(at: string): string;
}

const NOTHING = '/dev/null';

const strictlyWithin = (folder: string, candidate: string): boolean => folder !== candidate && isWithin(folder, candidate);

export function homeView({ home, env }: HomeAsked, hidden: readonly SecretPlace[]): HomeView {
  const hiddenAt = new Map(hidden.map(({ at, shows }) => [at, shows]));
  const openedFor = [...hiddenAt.keys(), ...cachePlaces(env, home).flatMap((cache) => [cache, asSeen(realOf(cache), home)])];
  const blank = [...hiddenAt.keys()].some((at) => isWithin(at, home));
  const omitted = (at: string): boolean => hiddenAt.get(at)?.length === 0;
  const readOnly = (at: string): string[] => ['--ro-bind-try', at, at];

  const entryOf = (at: string, entry: Dirent): string[] => {
    if (omitted(at)) return [];
    if (entry.isSymbolicLink()) return ['--symlink', readlinkSync(at), at];
    if (entry.isDirectory()) return folderOf(at);
    return entry.isFile() ? readOnly(at) : [];
  };

  function folderOf(at: string): string[] {
    const shows = hiddenAt.get(at);
    if (shows === undefined && !openedFor.some((one) => strictlyWithin(at, one))) return readOnly(at);
    const entries = entriesOf(at);
    if (entries === undefined) return shows === undefined ? readOnly(at) : [];
    const kept = shows === undefined ? entries : entries.filter((entry) => !entry.isDirectory() && named(entry.name, shows));
    return ['--tmpfs', at, ...kept.flatMap((entry) => entryOf(path.join(at, entry.name), entry))];
  }

  const inHome = (): string[] => (entriesOf(home) ?? []).flatMap((entry) => entryOf(path.join(home, entry.name), entry));
  const system = SYSTEM_FOLDERS.filter((folder) => existsSync(folder) && hidden.some(({ at }) => strictlyWithin(folder, at) && existsSync(at)));

  const placed = (target: string, followed: readonly string[] = []): string => {
    if (blank || !strictlyWithin(home, target)) return target;
    const names = path.relative(home, target).split(path.sep);
    for (let depth = 1; depth <= names.length; depth += 1) {
      const at = path.join(home, ...names.slice(0, depth));
      if (omitted(at) || followed.includes(at)) return target;
      const link = linkOf(at);
      if (link !== undefined) return placed(asSeen(path.join(path.resolve(path.dirname(at), link), ...names.slice(depth)), home), [...followed, at]);
    }
    return target;
  };

  const realHome = realOf(home);
  return {
    args: [
      ...system.flatMap(folderOf),
      '--tmpfs', home,
      ...(blank ? [] : inHome()),
      ...(realHome === home ? [] : ['--symlink', home, realHome]),
    ],
    sees: (file) => !blank && existsSync(file) && [asSeen(file, home), asSeen(realOf(file), home)].every((one) => isWithin(home, one) && ![...hiddenAt.keys()].some((at) => isWithin(at, one))),
    placed: (target) => placed(asSeen(target, home)),
    linked: (at) => path.join(placed(asSeen(path.dirname(at), home)), path.basename(at)),
  };
}

const bothWays = (places: readonly string[], home: string): string[] => [...new Set(places.flatMap((one) => [one, asSeen(realOf(one), home)]))];

const under = (folder: string, places: readonly string[], home: string): string[] => {
  const folders = bothWays([folder], home);
  const found = bothWays(places, home).flatMap((at) => folders.filter((one) => strictlyWithin(one, at)).map((one) => path.relative(one, at)));
  return [...new Set(found)].filter((name) => existsSync(path.join(folder, name)));
};

export function maskedIn(folder: string, view: HomeView, { home, hidden, keeps }: { home: string; hidden: readonly string[]; keeps: readonly string[] }): string[] {
  const kept = bothWays(keeps, home);
  return under(folder, hidden.filter((at) => !kept.includes(at)), home).filter((name) => linkOf(path.join(folder, name)) === undefined).flatMap((name) => {
    const target = path.join(view.placed(folder), name);
    return statSync(path.join(folder, name)).isDirectory() ? ['--tmpfs', target] : ['--ro-bind', NOTHING, target];
  });
}

export function programsIn(folder: string, view: HomeView, searched: readonly string[], home: string): string[] {
  const holders = new Set(under(folder, searched, home).map((name) => name.split(path.sep)[0]!));
  return [...holders].flatMap((name) => ['--ro-bind', path.join(folder, name), path.join(view.placed(folder), name)]);
}
