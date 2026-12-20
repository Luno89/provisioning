import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TraceMap, type SourceMapInput } from '@jridgewell/trace-mapping';
import { thisProcess } from '@koala/environments/run';
import { CHECKOUT_SOURCE } from '../../apps/backend/src/instances/lib/checkout-source.js';
import { OUT, ROOT } from './artifacts.js';
import type { Position, RanRange } from './collect.js';
import { stageLock, writeRunEnded } from './proof-store.js';
import { hashesOf, measuredRun, runTag, STAGED, STARTUP } from './staged.js';
import { mappedFunctions, type V8Function } from './mapped.js';
import { writeRan } from './ran-record.js';

export const LIVE = join(OUT, 'live');
export const POD_SOURCE = '/app';

export const checkoutPathOf = (path: string, root: string): string =>
  path === POD_SOURCE || path.startsWith(`${POD_SOURCE}/`) ? join(root, path.slice(POD_SOURCE.length)) : path;


export const runsInPod = (entry: string): boolean => entry.startsWith(`${POD_SOURCE}/`);

interface V8Script { url: string; functions: V8Function[] }
interface CachedMap { lineLengths: number[]; data: SourceMapInput }
export interface RawCoverage { result: V8Script[]; 'source-map-cache'?: Record<string, CachedMap>; unmapped?: string[] }

const raw = (dir: string): string => join(dir, 'raw');
export const measuring = (env: NodeJS.ProcessEnv): boolean => env.COUPLING_LIVE === '1';
export const browserFolder =(dir: string): string => join(raw(dir), 'browser');
export const FRONTEND = 'apps/frontend';
const pids = (dir: string): string => join(dir, 'pids');

export type CmdlineOf = (pid: number, recordedCwd?: string) => string | undefined;

export const resolvedArgs = (args: readonly string[], cwd: string | undefined): string =>
  args.filter(Boolean).map((arg) => (arg.startsWith('-') || isAbsolute(arg) || cwd === undefined ? arg : resolve(cwd, arg))).join(' ');

const procCwd = (pid: number): string | undefined => {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
};

export const cmdlineOf: CmdlineOf = (pid, recordedCwd) => {
  let args: string[];
  try {
    args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  } catch {
    return undefined;
  }
  return resolvedArgs(args, procCwd(pid) ?? recordedCwd);
};

const listedAs = (dir: string, pid: number): { entry: string; cwd?: string } => {
  let lines: string[];
  try {
    lines = readFileSync(join(pids(dir), String(pid)), 'utf8').split('\n').map((line) => line.trim());
  } catch {
    return { entry: '' };
  }
  return { entry: lines[0] ?? '', ...(lines[1] ? { cwd: lines[1] } : {}) };
};

const isOurs = (dir: string, pid: number, read: CmdlineOf): boolean => {
  const { entry, cwd } = listedAs(dir, pid);
  return entry !== '' && (read(pid, cwd) ?? '').includes(entry);
};

export const entriesOf = (dir = LIVE, read: CmdlineOf = cmdlineOf): string[] => liveProcesses(dir, read).map((pid) => listedAs(dir, pid).entry);

export function measuringProblem(entries: readonly string[]): string | undefined {
  if (entries.length === 0) return 'the dev stack is not measuring what the live suites run: stop it and start it with COUPLING_LIVE=1 npm run dev';
  if (!entries.some(runsInPod)) return 'the dev stack measures root but not your Koala\'s pods: stop it and start it again with COUPLING_LIVE=1 npm run dev, which applies the instance chart with dev.coverage';
  return undefined;
}

export function liveProcesses(dir = LIVE, read: CmdlineOf = cmdlineOf): number[] {
  if (!existsSync(pids(dir))) return [];
  return readdirSync(pids(dir)).filter((name) => /^\d+$/.test(name)).map(Number).filter((pid) => isOurs(dir, pid, read));
}

const coverageFiles = (dir: string): string[] => (existsSync(raw(dir)) ? readdirSync(raw(dir)).filter((name) => name.startsWith('coverage-') && name.endsWith('.json')) : []);
const answeredWith = (dir: string, pid: number): string => {
  const file = join(pids(dir), `${pid}.taken`);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

export const labelFile = (label: string): string => label.replace(/[^A-Za-z0-9.-]+/g, '_');

const pidOf = (coverageFile: string): number | undefined => {
  const found = /^coverage-(\d+)-/.exec(coverageFile)?.[1];
  return found === undefined ? undefined : Number(found);
};

const firstAnswerOf = (dir: string, pid: number): string => {
  const file = join(pids(dir), `${pid}.first`);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

export async function sample(label: string | undefined, dir = LIVE, read: CmdlineOf = cmdlineOf): Promise<void> {
  const before = new Set(coverageFiles(dir));
  const asked = liveProcesses(dir, read);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(join(dir, 'request'), id);
  for (;;) {
    const waiting = asked.filter((pid) => isOurs(dir, pid, read) && answeredWith(dir, pid) !== id);
    if (waiting.length === 0) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  const taken = coverageFiles(dir).filter((name) => !before.has(name));
  const startup = join(raw(dir), STARTUP);
  mkdirSync(startup, { recursive: true });
  writeFileSync(join(startup, 'label'), STARTUP);
  const running = new Set(liveProcesses(dir, read));
  for (const kept of readdirSync(startup).filter((name) => name.endsWith('.json'))) {
    if (!running.has(pidOf(kept) ?? -1)) rmSync(join(startup, kept), { force: true });
  }
  let into: string | undefined;
  if (label !== undefined) {
    into = join(raw(dir), labelFile(label));
    rmSync(into, { recursive: true, force: true });
    mkdirSync(into, { recursive: true });
    writeFileSync(join(into, 'label'), label);
  }
  for (const name of taken) {
    const pid = pidOf(name);
    const first = pid !== undefined && firstAnswerOf(dir, pid) === id;
    if (first) renameSync(join(raw(dir), name), join(startup, name));
    else if (into) renameSync(join(raw(dir), name), join(into, name));
    else rmSync(join(raw(dir), name), { force: true });
  }
}

function generatedAt(lineLengths: readonly number[], offset: number): Position {
  let start = 0;
  for (let line = 0; line < lineLengths.length; line += 1) {
    const end = start + lineLengths[line]! + 1;
    if (offset < end) return { line: line + 1, column: offset - start };
    start = end;
  }
  return { line: lineLengths.length, column: 0 };
}

export const kept = (file: string): boolean => !file.startsWith('..') && !file.includes('node_modules') && !/\.test\.tsx?$/.test(file) && !file.startsWith('tests/');

export function fileOfScript(url: string, root: string): string | undefined {
  if (url.startsWith(CHECKOUT_SOURCE)) return decodeURIComponent(url.slice(CHECKOUT_SOURCE.length));
  if (url.startsWith('file://')) return relative(root, checkoutPathOf(fileURLToPath(url), root));
  if (!url.startsWith('http://') && !url.startsWith('https://')) return undefined;
  const path = decodeURIComponent(new URL(url).pathname);
  if (path.startsWith('/@fs/')) return relative(root, checkoutPathOf(path.slice('/@fs'.length), root));
  if (path.startsWith('/@')) return undefined;
  return join(FRONTEND, path);
}

export function ranIn(coverage: RawCoverage, root: string): Record<string, RanRange[]> {
  const files: Record<string, RanRange[]> = {};
  for (const script of coverage.result) {
    const file = fileOfScript(script.url, root);
    if (file === undefined || !kept(file)) continue;
    const cached = coverage['source-map-cache']?.[script.url];
    if (!cached) {
      if (existsSync(join(root, file))) files[file] ??= [];
      continue;
    }
    if (existsSync(join(root, file))) files[file] ??= [];
    const map = new TraceMap(cached.data, script.url);
    for (const mapped of mappedFunctions(script.functions, map, (offset) => generatedAt(cached.lineLengths, offset))) {
      for (const { source, range } of mapped) {
        const named = source === null ? undefined : fileOfScript(source, root);
        if (named === undefined || !kept(named)) continue;
        (files[named] ??= []).push(range);
      }
    }
  }
  return files;
}

function ranInFolder(folder: string, root: string): Record<string, RanRange[]> {
  const files: Record<string, RanRange[]> = {};
  for (const file of readdirSync(folder).filter((entry) => entry.endsWith('.json'))) {
    for (const [path, ranges] of Object.entries(ranIn(JSON.parse(readFileSync(join(folder, file), 'utf8')) as RawCoverage, root))) {
      files[path] = [...(files[path] ?? []), ...ranges];
    }
  }
  return files;
}

export async function beforeMeasuredSuite(dir = LIVE, read: CmdlineOf = cmdlineOf): Promise<void> {
  const problem = measuringProblem(entriesOf(dir, read));
  if (problem) throw new Error(problem);
  await sample(undefined, dir, read);
  rmSync(browserFolder(dir), { recursive: true, force: true });
}

const unmappedIn = (folder: string): string[] =>
  readdirSync(folder).filter((entry) => entry.endsWith('.json')).flatMap((file) => (JSON.parse(readFileSync(join(folder, file), 'utf8')) as RawCoverage).unmapped ?? []);

function pagesInto(dir: string, suite: string): void {
  const pages = browserFolder(dir);
  if (!existsSync(pages)) return;
  for (const name of readdirSync(pages).filter((entry) => entry.endsWith('.json'))) renameSync(join(pages, name), join(suite, `page-${name}`));
  rmSync(pages, { recursive: true, force: true });
}

export interface MeasuredSuite { dir?: string; root?: string; read?: CmdlineOf; staged?: string; lock?: string; pins?: string; at?: string }

export async function afterMeasuredSuite(label: string, passed: boolean, measured: MeasuredSuite = {}): Promise<string> {
  const { dir = LIVE, root = ROOT, read = cmdlineOf, staged = STAGED, at = new Date().toISOString() } = measured;
  const folder = join(staged, runTag(thisProcess()));
  if (!passed) {
    await sample(undefined, dir, read);
    rmSync(browserFolder(dir), { recursive: true, force: true });
    writeRunEnded(folder, { at, results: { [label]: 'failed' }, hashes: hashesOf(root, [label]) });
    return `${label} failed, so its kept proofs are failed and what the dev stack ran during it is not kept`;
  }
  await sample(label, dir, read);
  const suite = join(raw(dir), labelFile(label));
  pagesInto(dir, suite);
  const unmapped = unmappedIn(suite);
  if (unmapped.length > 0) {
    rmSync(suite, { recursive: true, force: true });
    return `what ${label} ran is not kept, since its pages ran what no source map names: ${unmapped.join('; ')}`;
  }
  mkdirSync(folder, { recursive: true });
  const lock = stageLock(staged, measured.lock ?? readFileSync(join(root, 'package-lock.json'), 'utf8'), measured.pins ?? readFileSync(join(root, 'dependencies.pins.json'), 'utf8'));
  for (const [name, from] of [[STARTUP, join(raw(dir), STARTUP)], [label, suite]] as const) {
    writeRan(join(folder, `${labelFile(name)}.json`), measuredRun(root, name, ranInFolder(from, root), { lock, tags: ['vm'] }));
  }
  rmSync(suite, { recursive: true, force: true });
  writeRunEnded(folder, { at, results: { [STARTUP]: 'passed', [label]: 'passed' }, hashes: hashesOf(root, [label]) });
  return `what the dev stack ran during ${label} is kept for the coupler at the vm layer; npm run test:coupling judges it`;
}

async function main(command: string | undefined, label: string | undefined): Promise<void> {
  if (command === 'discard') await sample(undefined);
  else if (command === 'sample' && label) await sample(label);
  else throw new Error('usage: live.ts discard | sample <label>');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv[2], process.argv[3]).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
