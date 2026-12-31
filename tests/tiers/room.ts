import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { stat, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { bytes, freeAt, localCommands, roomStep, runSteps, StepFailed, terminalReporter, type CommandRunner, type Reporter, type RoomContext, type Step } from '@koala/provision';
import { IMAGE_BUILD_NEEDS, RUN_NEEDS, VM_RUN_NEEDS } from '../../packages/provision/testing/footprint.js';
import { DISK_TESTS } from '@koala/environments';
import { RUN_VARIABLE } from '@koala/environments/run';
import { askedThrough, dockerUsage } from '../lib/docker-usage.js';
import { locked } from '../lib/file-lock.js';
import { computerNow, givenBack, largestUsers, type Computer } from '../lib/memory.js';
import { dropWaiting, keepWaiting, memoryWaits, runsDir } from '../lib/test-runs.js';

const HERE = fileURLToPath(import.meta.url);
export const SWEEP_COMMAND = 'npm run images:sweep';
export const KUBELET = '/var/lib/kubelet';
const PODS_STOP_UNDER = 0.05;

export interface Place { free: number; size: number; device: number }

async function placeAt(path: string): Promise<Place | undefined> {
  if (!existsSync(path)) return undefined;
  const [disk, folder] = [await statfs(path), await stat(path)];
  return { free: disk.bavail * disk.bsize, size: disk.blocks * disk.bsize, device: folder.dev };
}

const saidBy = async (commands: CommandRunner, command: string, ...args: string[]): Promise<string> => (await commands.run({ command, args }, { line: () => undefined })).stdout.trim();

async function dockerFolders(commands: CommandRunner): Promise<{ images: string; data: string }> {
  const [data = '', driver = '', address = ''] = (await saidBy(commands, 'docker', 'info', '--format', '{{.DockerRootDir}}\n{{json .DriverStatus}}\n{{with .Containerd}}{{.Address}}{{end}}')).split('\n');
  if (!driver.includes('io.containerd.') || address.includes('/docker/containerd/')) return { images: data, data };
  const images = /^root = ['"](.+)['"]$/m.exec(await saidBy(commands, 'containerd', 'config', 'dump'))?.[1];
  if (images === undefined) throw new Error('containerd keeps Docker\'s images, and its settings name no folder it keeps them in');
  return { images, data };
}

export async function dockerRooms(commands: CommandRunner, purpose: string, needs: number, at: (path: string) => Promise<Place | undefined> = placeAt): Promise<Step<RoomContext>[]> {
  const folders = await dockerFolders(commands);
  const images = await at(folders.images);
  if (images === undefined) throw new Error(`Docker keeps its images in ${folders.images}, which is not there`);
  const clusters = [
    { path: KUBELET, asks: 'this computer\'s cluster, below which it stops its pods' },
    { path: folders.data, asks: 'the clusters tests run in Docker, below which they stop their pods' },
  ];
  const found = (await Promise.all(clusters.map(async (one) => ({ ...one, place: await at(one.path) })))).flatMap(({ place, ...one }) => (place === undefined ? [] : [{ ...one, place }]));
  const left = (place: Place): number => Math.ceil(place.size * PODS_STOP_UNDER);
  const reserve = found.some(({ place }) => place.device === images.device) ? left(images) : 0;
  const using = async (): Promise<string> => (await dockerUsage(['--format', '{{.Type}} ({{.Size}})'], askedThrough(commands))).split('\n').join(', ');
  const step = (path: string, place: Place, asks: string, amount: number): Promise<Step<RoomContext>> =>
    roomStep({ id: `room-${path}`, for: asks, path, needs: amount, free: async () => (await at(path) ?? place).free, using, frees: SWEEP_COMMAND });
  return Promise.all([
    step(folders.images, images, reserve === 0 ? purpose : `${purpose}, with ${bytes(reserve)} of it left over, below which a cluster on that filesystem stops its pods`, needs + reserve),
    ...found.filter(({ place }) => place.device !== images.device).map((one) => step(one.path, one.place, one.asks, left(one.place))),
  ]);
}

const reported = (): Reporter => terminalReporter({ write: (text: string) => process.stdout.write(text) });

export async function roomForImageBuild(): Promise<void> {
  const commands = localCommands(process.env);
  await runSteps(await dockerRooms(commands, 'a build of Koala\'s image', IMAGE_BUILD_NEEDS), { commands }, reported());
}

export async function roomForRuns(runs: number, vms = false): Promise<void> {
  const purpose = runs === 1 ? 'a test run' : `${runs} test runs side by side`;
  const commands = localCommands(process.env);
  const steps = [
    await roomStep({ id: 'room', for: purpose, path: tmpdir(), needs: RUN_NEEDS * runs }),
    ...await dockerRooms(commands, purpose, RUN_NEEDS * runs),
  ];
  if (vms) {
    mkdirSync(DISK_TESTS, { recursive: true });
    steps.push(await roomStep({ id: 'vm-room', for: runs === 1 ? 'a VM suite' : `${runs} VM suites side by side`, path: DISK_TESTS, needs: VM_RUN_NEEDS * runs }));
  }
  await runSteps(steps, { commands }, reported());
}

const MB = 1024 ** 2;
const MEMORY = 'this computer\'s memory (swap not counted)';

export class MemoryShortError extends Error {
  override name = 'MemoryShortError';
}

export async function roomInMemory(purpose: string, needsMB: number, now: () => Computer = computerNow, reporter: Reporter = reported()): Promise<void> {
  const { memory, programs } = now();
  const step = await roomStep({ id: 'memory-room', for: purpose, path: MEMORY, needs: needsMB * MB, free: async () => memory.availableMB * MB, using: async () => largestUsers(programs) });
  try {
    await runSteps([step], { commands: localCommands(process.env) }, reporter);
  } catch (err) {
    throw err instanceof StepFailed ? new MemoryShortError(err.why, { cause: err }) : err;
  }
}

export interface MemoryAsked {
  lock: string;
  purpose: string;
  needsMB: number;
  now?: () => Computer;
  reporter?: Reporter;
  run?: string | undefined;
  me?: number;
  runs?: string;
  again?: () => Promise<unknown>;
}

const LOOK_EVERY = 1000;

export async function startedWithMemory<T>(asked: MemoryAsked, start: () => T): Promise<T> {
  const { lock, purpose, needsMB, now = computerNow, reporter, run = process.env[RUN_VARIABLE], me = process.pid, runs = runsDir(), again = () => pause(LOOK_EVERY) } = asked;
  const comesBack = (computer: Computer): string[] | undefined => {
    const { totalMB, availableMB } = computer.memory;
    if (run === undefined || needsMB <= availableMB || needsMB > totalMB) return undefined;
    const { mb, who, ending } = givenBack(computer, { run, me, waits: memoryWaits(runs) });
    return ending || availableMB + mb >= needsMB ? who : undefined;
  };
  const tried = (): Promise<{ started: T } | { waitsFor: string[] }> => locked(lock, 'the start of another VM', async () => {
    dropWaiting(runs, me);
    const computer = now();
    const waitsFor = comesBack(computer);
    if (waitsFor !== undefined) {
      keepWaiting(runs, me, `memory for ${purpose}`, needsMB);
      return { waitsFor };
    }
    await roomInMemory(purpose, needsMB, () => computer, reporter);
    return { started: start() };
  });
  mkdirSync(dirname(lock), { recursive: true });
  let said = false;
  try {
    for (;;) {
      const now = await tried();
      if ('started' in now) return now.started;
      if (!said) console.log(`  ⏳ ${purpose} waits for ${bytes(needsMB * MB)} of memory, until a VM of this test run's other files ends: ${now.waitsFor.join(', ') || 'a process that is ending'}`);
      said = true;
      await again();
    }
  } finally {
    dropWaiting(runs, me);
  }
}

export const suitesBeside = (freeBytes: number, eachNeeds: number): number => Math.max(1, Math.floor(freeBytes / eachNeeds));

export async function vmSuitesBeside(): Promise<number> {
  mkdirSync(DISK_TESTS, { recursive: true });
  return suitesBeside(await freeAt(DISK_TESTS), VM_RUN_NEEDS);
}

export function refuseWithoutRoom(cwd: string, runs = 1, vms = false): void {
  const checked = spawnSync('npx', ['tsx', HERE, String(runs), ...(vms ? ['vms'] : [])], { cwd, stdio: 'inherit' });
  if (checked.status !== 0) throw new Error(`there is not room for ${runs === 1 ? 'a test run' : `${runs} test runs`} where tests write; it is said above`);
}

if (process.argv[1] === HERE) {
  roomForRuns(Number(process.argv[2] ?? '1'), process.argv[3] === 'vms').catch((err: unknown) => {
    if (!(err instanceof StepFailed)) process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
