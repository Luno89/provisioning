import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { threadId } from 'node:worker_threads';

export interface RunningFile { file: string; startedAt: number; doing: string; doingSince: number; lastLine?: string; changedAt: number }
export interface AreaProgress { files: number; done: number }
export interface LayerProgress { files: number; done: number; failed: number; startedAt: number; endedAt?: number; areas: Record<string, AreaProgress> }
export interface RunStatus { pid: number; checkout: string; workspace: string; group?: string; startedAt: number; files: Record<string, RunningFile>; layers?: Record<string, LayerProgress> }

export const RUNS_DIR = 'KOALA_TEST_RUNS';
export const GROUP = 'KOALA_TEST_GROUP';
export const QUIET_AFTER_MS = 4 * 60_000;
const LONGEST_LINE = 300;

export const runsDir = (): string => process.env[RUNS_DIR] ?? join(tmpdir(), `koala-test-runs-${userInfo().username}`);

export function keepStatus(dir: string, status: RunStatus): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${status.pid}.json`);
  writeFileSync(`${file}.next`, JSON.stringify(status));
  renameSync(`${file}.next`, file);
}

export const dropStatus = (dir: string, pid: number): void => rmSync(join(dir, `${pid}.json`), { force: true });

const cutFile = (dir: string, run: string): string => join(dir, `cut-${run}`);

export function keepCut(dir: string, run: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(cutFile(dir, run), '');
}

export const dropCut = (dir: string, run: string): void => rmSync(cutFile(dir, run), { force: true });

export const cutKept = (dir: string, run: string): boolean => existsSync(cutFile(dir, run));

const ENDED_FILE = /^ended-(\d+)\.json$/;

export function keepEnded(dir: string, status: RunStatus): void {
  if (!status.group) return;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `ended-${status.pid}.json`);
  writeFileSync(`${file}.next`, JSON.stringify({ ...status, files: {} }));
  renameSync(`${file}.next`, file);
}

export function endedRuns(dir: string, group: string): RunStatus[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => ENDED_FILE.test(name)).flatMap((name) => {
    const status = readJson<RunStatus>(join(dir, name));
    return status?.group === group ? [status] : [];
  });
}

export function forgetEnded(dir: string, group: string): void {
  for (const run of endedRuns(dir, group)) rmSync(join(dir, `ended-${run.pid}.json`), { force: true });
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const RUN_FILE = /^(\d+)\.json$/;
const WORKER_FILE = /^(\d+)\.w(\d+)-\d+\.json$/;

function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`the test run status ${path} could not be read: ${(err as Error).message}`);
  }
}

export function keepDoing(dir: string, run: string, doing: WorkerDoing): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${run}.w${process.pid}-${threadId}.json`);
  writeFileSync(`${file}.next`, JSON.stringify(doing));
  renameSync(`${file}.next`, file);
}

export const dropDoing = (dir: string, run: string): void => rmSync(join(dir, `${run}.w${process.pid}-${threadId}.json`), { force: true });

export interface WorkerAt { pid: number; doing: string; since: number }

export function workerOf(dir: string, run: number, file: string, path: string): WorkerAt | undefined {
  if (!existsSync(dir)) return undefined;
  for (const name of readdirSync(dir)) {
    const match = WORKER_FILE.exec(name);
    if (!match || Number(match[1]) !== run) continue;
    const doing = readJson<WorkerDoing>(join(dir, name));
    if (doing && (doing.file === file || doing.path === path)) return { pid: Number(match[2]), doing: doing.doing, since: doing.since };
  }
  return undefined;
}

export function workersRunning(dir: string): Map<number, string> {
  const files = new Map<number, string>();
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir)) {
    const pid = Number(WORKER_FILE.exec(name)?.[2]);
    if (!pid) continue;
    const path = readJson<WorkerDoing>(join(dir, name))?.path;
    if (path !== undefined) files.set(pid, path);
  }
  return files;
}

const WAITING_FILE = /^waiting-(\d+)\.json$/;

const waitingFile = (dir: string, pid: number): string => join(dir, `waiting-${pid}.json`);

interface KeptWaiting { what: string; needsMB?: number }

export function keepWaiting(dir: string, pid: number, what: string, needsMB?: number): void {
  mkdirSync(dir, { recursive: true });
  const file = waitingFile(dir, pid);
  writeFileSync(`${file}.next`, JSON.stringify({ what, needsMB }));
  renameSync(`${file}.next`, file);
}

export const dropWaiting = (dir: string, pid: number): void => rmSync(waitingFile(dir, pid), { force: true });

export function waitingAmong(dir: string, pids: readonly number[]): string | undefined {
  if (!existsSync(dir)) return undefined;
  const among = new Set(pids);
  for (const name of readdirSync(dir)) {
    const pid = Number(WAITING_FILE.exec(name)?.[1]);
    if (!among.has(pid)) continue;
    const kept = readJson<KeptWaiting>(join(dir, name));
    if (kept) return kept.what;
  }
  return undefined;
}

export function memoryWaits(dir: string): Map<number, number> {
  const waits = new Map<number, number>();
  if (!existsSync(dir)) return waits;
  for (const name of readdirSync(dir)) {
    const pid = Number(WAITING_FILE.exec(name)?.[1]);
    const needsMB = pid ? readJson<KeptWaiting>(join(dir, name))?.needsMB : undefined;
    if (needsMB !== undefined) waits.set(pid, needsMB);
  }
  return waits;
}

export async function whileWaiting<T>(what: string, wait: () => Promise<T>, dir: string = runsDir(), pid: number = process.pid): Promise<T> {
  keepWaiting(dir, pid, what);
  try {
    return await wait();
  } finally {
    dropWaiting(dir, pid);
  }
}

export function liveRuns(dir: string = runsDir()): RunStatus[] {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir);
  const workers = new Map<number, WorkerDoing[]>();
  for (const name of names) {
    const match = WORKER_FILE.exec(name);
    if (!match) continue;
    const path = join(dir, name);
    if (!alive(Number(match[1])) || !alive(Number(match[2]))) { rmSync(path, { force: true }); continue; }
    const doing = readJson<WorkerDoing>(path);
    if (doing) workers.set(Number(match[1]), [...(workers.get(Number(match[1])) ?? []), doing]);
  }
  return names.filter((name) => RUN_FILE.test(name)).flatMap((name) => {
    const path = join(dir, name);
    const status = readJson<RunStatus>(path);
    if (!status) return [];
    if (alive(status.pid)) return [withWorkers(status, workers.get(status.pid) ?? [])];
    rmSync(path, { force: true });
    return [];
  }).sort((a, b) => a.startedAt - b.startedAt);
}

export function heard(file: RunningFile, content: string, now: number): RunningFile {
  const line = content.split('\n').map((one) => one.trim()).filter(Boolean).at(-1)?.slice(0, LONGEST_LINE);
  if (!line || line === file.lastLine) return file;
  return { ...file, lastLine: line, changedAt: now };
}

export const doing = (file: RunningFile, what: string, now: number): RunningFile => ({ ...file, doing: what, doingSince: now, changedAt: now });

export const spoken = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min`);

export const quietLine = (file: RunningFile, now: number, name: string = basename(file.file)): string =>
  `${name} › ${file.doing}: quiet ${spoken(now - file.changedAt)}; ${file.lastLine ? `last said: ${file.lastLine}` : 'it has said nothing yet'}`;

const plural = (count: number, one: string, many: string): string => (count === 1 ? `1 ${one}` : `${count} ${many}`);

export function statusReport(runs: readonly RunStatus[], now: number): string[] {
  if (runs.length === 0) return ['no test runs are live on this machine'];
  return [
    `${plural(runs.length, 'test run', 'test runs')} live on this machine`,
    ...runs.flatMap((run) => {
      const files = Object.values(run.files);
      return [
        `${run.checkout} · ${run.workspace} · pid ${run.pid} · running ${spoken(now - run.startedAt)} · ${files.length === 0 ? 'no file running' : `${plural(files.length, 'file', 'files')} running`}`,
        ...files.map((file) => `  ${quietLine(file, now, file.file)}`),
      ];
    }),
  ];
}

export interface TaskShape { id: string; name: string; type: 'test' | 'suite'; mode: string; suite?: TaskShape; file?: TaskShape; tasks?: TaskShape[]; result?: { state?: string } }
export interface WorkerDoing { file: string; path?: string; doing: string; since: number }

export const RUN_PID = 'KOALA_TEST_RUN_PID';

const suitesOf = (task: TaskShape): TaskShape[] => (task.suite && task.suite !== task.file ? [...suitesOf(task.suite), task.suite] : []);

export const testName = (test: TaskShape): string => [...suitesOf(test).map((suite) => suite.name), test.name].join(' › ');

const testsIn = (task: TaskShape): TaskShape[] => (task.type === 'test' ? [task] : (task.tasks ?? []).flatMap(testsIn));

export function afterTest(test: TaskShape): string {
  const toRun = testsIn(test.file ?? test).filter((one) => one !== test && one.mode === 'run' && !one.result?.state);
  if (toRun.length === 0) return 'afterAll';
  const suites = suitesOf(test);
  const finished = [...suites].reverse().find((suite) => !toRun.some((one) => suitesOf(one).includes(suite)));
  if (!finished) return 'between tests';
  return `${[...suites.slice(0, suites.indexOf(finished)).map((suite) => suite.name), finished.name].join(' › ')} › afterAll`;
}

export function withWorkers(run: RunStatus, workers: readonly WorkerDoing[]): RunStatus {
  const files = { ...run.files };
  for (const worker of workers) {
    const file = files[worker.file];
    if (!file || worker.since < file.doingSince) continue;
    files[worker.file] = { ...file, doing: worker.doing, doingSince: worker.since, changedAt: Math.max(file.changedAt, worker.since) };
  }
  return { ...run, files };
}

export function areaOf(file: string): string {
  const parts = file.split('/');
  if (parts[0] === 'tests') return parts[1] ?? 'tests';
  const inWorkspace = parts[0] === 'apps' || parts[0] === 'packages' ? parts.slice(2) : parts;
  const workspace = parts[0] === 'apps' || parts[0] === 'packages' ? parts[1] ?? parts[0]! : parts[0]!;
  if (inWorkspace[0] !== 'src') return inWorkspace.length > 1 ? inWorkspace[0]! : workspace;
  if (inWorkspace[1] === 'features' && inWorkspace.length > 3) return inWorkspace[2]!;
  return inWorkspace.length > 2 ? inWorkspace[1]! : workspace;
}

export function planned(files: readonly { layer: string; file: string }[], now: number): Record<string, LayerProgress> {
  const layers: Record<string, LayerProgress> = {};
  for (const { layer, file } of files) {
    const area = areaOf(file);
    const was = layers[layer] ?? { files: 0, done: 0, failed: 0, startedAt: now, areas: {} };
    const inArea = was.areas[area] ?? { files: 0, done: 0 };
    layers[layer] = { ...was, files: was.files + 1, areas: { ...was.areas, [area]: { ...inArea, files: inArea.files + 1 } } };
  }
  return layers;
}

export function fileEnded(layers: Record<string, LayerProgress>, layer: string, file: string, failed: boolean, now: number): Record<string, LayerProgress> {
  const was = layers[layer];
  if (!was) return layers;
  const area = areaOf(file);
  const inArea = was.areas[area] ?? { files: 0, done: 0 };
  const done = was.done + 1;
  return {
    ...layers,
    [layer]: {
      ...was,
      done,
      failed: was.failed + (failed ? 1 : 0),
      ...(done >= was.files ? { endedAt: now } : {}),
      areas: { ...was.areas, [area]: { ...inArea, done: inArea.done + 1 } },
    },
  };
}

const layerSaid = (layer: string, progress: LayerProgress): string => {
  if (progress.endedAt === undefined) return `${layer} ${progress.done}/${progress.files}`;
  if (progress.failed > 0) return `${layer} ✗ ${progress.failed} failed`;
  return `${layer} ✓ ${spoken(progress.endedAt - progress.startedAt)}`;
};

export function progressLines(runs: readonly RunStatus[], now: number): string[] {
  const workspaces = [...new Set([...runs].sort((a, b) => a.startedAt - b.startedAt).map((run) => run.workspace))];
  return workspaces.flatMap((workspace) => {
    const own = runs.filter((run) => run.workspace === workspace).sort((a, b) => a.startedAt - b.startedAt);
    const layers = own.flatMap((run) => Object.entries(run.layers ?? {}));
    const going = layers.filter(([, progress]) => progress.endedAt === undefined);
    const running = own.flatMap((run) => Object.values(run.files)).sort((a, b) => a.startedAt - b.startedAt);
    const areas = going.flatMap(([, progress]) => Object.entries(progress.areas)).sort(([a], [b]) => a.localeCompare(b));
    return [
      `${workspace}  ${layers.map(([layer, progress]) => layerSaid(layer, progress)).join(' · ') || 'starting'}`,
      ...running.map((file) => `    running  ${areaOf(file.file)}  ${basename(file.file)}  ${spoken(now - file.startedAt)}`),
      ...(areas.length > 0 ? [`    areas  ${areas.map(([area, progress]) => (progress.done >= progress.files ? `${area} ✓` : `${area} ${progress.done}/${progress.files}`)).join(' · ')}`] : []),
    ];
  });
}

export function layerEndings(before: readonly RunStatus[], after: readonly RunStatus[]): string[] {
  const endedBefore = new Set(before.flatMap((run) => Object.entries(run.layers ?? {}).filter(([, progress]) => progress.endedAt !== undefined).map(([layer]) => `${run.pid} ${layer}`)));
  return after.flatMap((run) => Object.entries(run.layers ?? {})
    .filter(([layer, progress]) => progress.endedAt !== undefined && !endedBefore.has(`${run.pid} ${layer}`))
    .map(([layer, progress]) => `${run.workspace} · ${layer}: ${plural(progress.files, 'file', 'files')} in ${spoken(progress.endedAt! - progress.startedAt)}${progress.failed > 0 ? `, ${progress.failed} failed` : ''}`));
}
