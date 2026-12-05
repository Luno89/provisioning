import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { VmIdentity } from './disposable-vm.js';
import { until, waiting } from './until.js';

export interface RootInputs {
  env: Record<string, string>;
  composeEnv: Record<string, string>;
  backendEnv: Record<string, string>;
}

export interface RootSnapshot {
  commit: string;
  inputs: RootInputs;
  setupCode: string;
  identity: VmIdentity;
  at: string;
}

const sorted = (values: Record<string, string>): [string, string][] => Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
const canonical = (inputs: RootInputs): string => JSON.stringify([sorted(inputs.env), sorted(inputs.composeEnv), sorted(inputs.backendEnv)]);

export function rootSnapshotKey(commit: string, inputs: RootInputs): string {
  return `${commit.slice(0, 12)}-${createHash('sha256').update(`${commit}\0${canonical(inputs)}`).digest('hex').slice(0, 12)}`;
}

export function snapshotVerdict(recorded: string | undefined, commit: string, inputs: RootInputs): { use: RootSnapshot } | { rebuild: string } {
  if (recorded === undefined) return { rebuild: 'no root is bootstrapped yet for this commit' };
  let record: Partial<RootSnapshot>;
  try {
    record = JSON.parse(recorded) as Partial<RootSnapshot>;
  } catch (err) {
    throw new Error(`the root snapshot's record cannot be read, so which commit it is cannot be told: ${(err as Error).message}`);
  }
  if (!record.commit) throw new Error('the root snapshot\'s record names no commit, so which commit it is cannot be told');
  if (!record.setupCode) throw new Error('the root snapshot\'s record names no setup code, so its root cannot be signed up to');
  if (!record.identity?.privateKey || !record.identity.macs) throw new Error('the root snapshot\'s record keeps no key or network addresses of the root it was made from, so a copy of it cannot be reached');
  if (record.commit !== commit) return { rebuild: `the snapshot is of ${record.commit}, not ${commit}, the commit under test` };
  if (!record.inputs || canonical(record.inputs) !== canonical(inputs)) return { rebuild: 'the snapshot was bootstrapped with other inputs than this suite gives' };
  return { use: record as RootSnapshot };
}

export function lockHolder(held: string | undefined, running: (pid: number) => boolean): number | undefined {
  const pid = Number(held?.trim());
  return Number.isInteger(pid) && pid > 0 && running(pid) ? pid : undefined;
}

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const readIfThere = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

async function locked<T>(lock: string, what: string, work: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const holder = lockHolder(readIfThere(lock), running);
      if (holder === undefined) {
        rmSync(lock, { force: true });
        continue;
      }
      await until(`${what}, which process ${holder} is bootstrapping`, async () => {
        if (!existsSync(lock)) return true;
        return lockHolder(readIfThere(lock), running) === undefined ? true : waiting(`process ${holder} still bootstraps it`);
      }, async () => undefined);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { force: true });
  }
}

export interface BootstrappedRoot { disk: string; record: RootSnapshot }

export async function rootSnapshot(cache: string, commit: string, inputs: RootInputs, say: (line: string) => void, bootstrap: (into: string) => Promise<{ setupCode: string; identity: VmIdentity }>): Promise<BootstrappedRoot> {
  mkdirSync(cache, { recursive: true });
  const key = rootSnapshotKey(commit, inputs);
  const disk = join(cache, `lab-root-${key}.qcow2`);
  const recordFile = join(cache, `lab-root-${key}.json`);
  return locked(join(cache, `lab-root-${key}.lock`), `root bootstrapped from ${commit.slice(0, 12)}`, async () => {
    const verdict = existsSync(disk) ? snapshotVerdict(readIfThere(recordFile), commit, inputs) : { rebuild: 'no root is bootstrapped yet for this commit' };
    if ('use' in verdict) {
      say(`root boots from its snapshot, bootstrapped from ${commit.slice(0, 12)} at ${verdict.use.at}`);
      return { disk, record: verdict.use };
    }
    say(`root is bootstrapped and kept as a snapshot: ${verdict.rebuild}`);
    rmSync(disk, { force: true });
    rmSync(recordFile, { force: true });
    const { setupCode, identity } = await bootstrap(`${disk}.partial`);
    const record: RootSnapshot = { commit, inputs, setupCode, identity, at: new Date().toISOString() };
    renameSync(`${disk}.partial`, disk);
    writeFileSync(recordFile, JSON.stringify(record, null, 2));
    const prefix = commit.slice(0, 12);
    for (const older of readdirSync(cache).filter((file) => file.startsWith('lab-root-') && !file.startsWith(`lab-root-${prefix}-`) && !file.endsWith('.lock'))) rmSync(join(cache, older), { force: true });
    return { disk, record };
  });
}
