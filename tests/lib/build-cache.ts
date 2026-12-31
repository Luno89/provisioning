import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytes } from '@koala/provision';
import { dockerUsage } from './docker-usage.js';
import { said } from './processes.js';
import { MAIN } from './worktree-sweep.js';

const LAYERS = /^(RUN|COPY|ADD|WORKDIR)\s+/;
const DOCKERFILE = 'Dockerfile';
const UNITS: Readonly<Record<string, number>> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };

export interface Stage { name: string | undefined; steps: string[] }
export interface CacheRecord { id: string; parent?: string; description: string; inUse: boolean; used: string; size: number }
export interface Counted { steps: number; size: number }
export interface SweptCache { removed: Counted; refused: Counted; kept: Counted; others: Counted }

const spaced = (text: string): string => text.trim().replace(/\s+/g, ' ');

export function stagesOf(dockerfile: string): Stage[] {
  const stages: Stage[] = [];
  const lines = dockerfile.split('\n').filter((line) => !/^\s*(#|$)/.test(line)).join('\n').replace(/\\\n/g, ' ').split('\n').map(spaced);
  for (const line of lines) {
    const from = /^FROM (?:--\S+ )*(\S+)(?: AS (\S+))?$/i.exec(line);
    if (from) stages.push({ name: from[2], steps: [...(stages.find((stage) => stage.name === from[1])?.steps ?? [])] });
    else if (LAYERS.test(line)) stages.at(-1)?.steps.push(line);
  }
  return stages;
}

export const chainsOf = (dockerfiles: readonly string[]): Set<string> =>
  new Set(dockerfiles.flatMap(stagesOf).flatMap(({ steps }) => steps.map((_, at) => steps.slice(0, at + 1).join('\n'))));

export function cachedStep(description: string): string | undefined {
  const ran = /^mount \/ from exec \/bin\/sh -c ([\s\S]+)$/.exec(description);
  if (ran) return spaced(`RUN ${ran[1]!}`);
  const step = /^\[(?:[^\]]+ )?\d+\/\d+\] ([\s\S]+)$/.exec(description);
  return step ? spaced(step[1]!) : undefined;
}

export function sizeIn(said: string): number {
  const found = /^([\d.]+)([kMGT]?B)$/.exec(said);
  if (!found) throw new Error(`Docker said "${said}" for a size`);
  return Math.round(Number(found[1]) * UNITS[found[2]!]!);
}

export function cacheRecordsIn(listed: string): CacheRecord[] {
  return (JSON.parse(listed) as { ID: string; Parent: string; Description: string; InUse: string; CreatedAt: string; LastUsedAt: string; Size: string }[]).map((one) => ({
    id: one.ID.replace(/\*$/, ''), description: one.Description, inUse: one.InUse === 'true', used: one.LastUsedAt || one.CreatedAt, size: sizeIn(one.Size), ...(one.Parent === '' ? {} : { parent: one.Parent }),
  }));
}

export function supersededSteps(records: readonly CacheRecord[], ours: ReadonlySet<string>, current: ReadonlySet<string>): { superseded: CacheRecord[]; kept: CacheRecord[] } {
  const byId = new Map(records.map((one) => [one.id, one]));
  const lineOf = (record: CacheRecord): CacheRecord[] => {
    const line: CacheRecord[] = [];
    for (let at: CacheRecord | undefined = record; at !== undefined; at = at.parent === undefined ? undefined : byId.get(at.parent)) line.unshift(at);
    return line;
  };
  const mine = records.filter((one) => cachedStep(one.description) !== undefined).map((record) => {
    const steps = lineOf(record).filter((one) => cachedStep(one.description) !== undefined);
    return { record, steps, chain: steps.map((one) => cachedStep(one.description)).join('\n') };
  }).filter((one) => ours.has(one.chain));

  const last = new Map<string, (typeof mine)[number]>();
  for (const one of mine) if (current.has(one.chain) && one.record.used >= (last.get(one.chain)?.record.used ?? '')) last.set(one.chain, one);
  const keeps = new Set([...last.values()].flatMap((one) => one.steps.map((step) => step.id)));

  const taken = new Set<string>();
  const superseded: CacheRecord[] = [];
  for (const { record } of [...mine].sort((a, b) => b.steps.length - a.steps.length)) {
    if (keeps.has(record.id) || record.inUse || records.some((one) => one.parent === record.id && !taken.has(one.id))) continue;
    taken.add(record.id);
    superseded.push(record);
  }
  return { superseded, kept: mine.map((one) => one.record).filter((one) => !taken.has(one.id)) };
}

const counted = (records: readonly CacheRecord[]): Counted => ({ steps: records.length, size: records.reduce((sum, one) => sum + one.size, 0) });
const stepsSaid = ({ steps, size }: Counted): string => `${steps} cached build step${steps === 1 ? '' : 's'} (${bytes(size)})`;

export function cacheReport(swept: SweptCache, dryRun: boolean): string[] {
  return [
    ...(swept.removed.steps === 0 ? [] : [`${dryRun ? 'would remove' : 'removed'} ${stepsSaid(swept.removed)}: a newer build of Koala's image replaced ${swept.removed.steps === 1 ? 'it' : 'each'}`]),
    ...(swept.refused.steps === 0 ? [] : [`not removed ${stepsSaid(swept.refused)}: Docker still uses ${swept.refused.steps === 1 ? 'it' : 'them'}`]),
    ...(swept.removed.steps + swept.refused.steps > 0 ? [] : ['no cached build step was replaced by a newer build']),
    ...(swept.kept.steps === 0 ? [] : [`kept ${stepsSaid(swept.kept)}: the next build of Koala's image reuses them, so it downloads nothing again`]),
    ...(swept.others.steps === 0 ? [] : [`left alone ${swept.others.steps} other entries of Docker's build cache (${bytes(swept.others.size)}): no Dockerfile of Koala's image made them`]),
  ];
}

export const cacheRecords = async (): Promise<CacheRecord[]> => cacheRecordsIn(await dockerUsage(['-v', '--format', '{{json .BuildCache}}']));

export async function forgetSteps(records: readonly CacheRecord[]): Promise<void> {
  for (const one of records) await said('docker', 'buildx', 'prune', '--force', '--all', '--filter', `id=${one.id}`);
}

export async function dockerfilesOf(repo: string): Promise<{ ever: string[]; current: string[] }> {
  const git = (...args: string[]): Promise<string> => said('git', '-C', repo, ...args);
  const commits = (await git('log', '--all', '--diff-filter=AM', '--format=%H', '--', DOCKERFILE)).split('\n').filter(Boolean);
  const current = [await git('show', `${MAIN}:${DOCKERFILE}`), readFileSync(join(repo, DOCKERFILE), 'utf8')];
  return { ever: [...current, ...await Promise.all(commits.map((commit) => git('show', `${commit}:${DOCKERFILE}`)))], current };
}

export async function sweepBuildCache(repo: string, dryRun: boolean): Promise<SweptCache> {
  const { ever, current } = await dockerfilesOf(repo);
  const records = await cacheRecords();
  const { superseded, kept } = supersededSteps(records, chainsOf(ever), chainsOf(current));
  const others = counted(records.filter((one) => !superseded.includes(one) && !kept.includes(one)));
  if (dryRun) return { removed: counted(superseded), refused: counted([]), kept: counted(kept), others };
  await forgetSteps(superseded);
  const left = superseded.length === 0 ? new Set<string>() : new Set((await cacheRecords()).map((one) => one.id));
  return { removed: counted(superseded.filter((one) => !left.has(one.id))), refused: counted(superseded.filter((one) => left.has(one.id))), kept: counted(kept), others };
}

export const sweepBuildCacheLines = async (repo: string, dryRun: boolean): Promise<string[]> => cacheReport(await sweepBuildCache(repo, dryRun), dryRun);
