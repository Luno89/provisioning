import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { freeAt, localCommands, roomStep, runSteps, StepFailed, terminalReporter } from '@koala/provision';
import { RUN_NEEDS, VM_RUN_NEEDS } from '../../packages/provision/testing/footprint.js';
import { DISK_TESTS } from '@koala/environments';
import { suitesBeside } from '../lib/gates.js';

const HERE = fileURLToPath(import.meta.url);

export async function roomForRuns(runs: number, vms = false): Promise<void> {
  const steps = [await roomStep({ id: 'room', for: runs === 1 ? 'a test run' : `${runs} test runs side by side`, path: tmpdir(), needs: RUN_NEEDS * runs })];
  if (vms) {
    mkdirSync(DISK_TESTS, { recursive: true });
    steps.push(await roomStep({ id: 'vm-room', for: runs === 1 ? 'a VM suite' : `${runs} VM suites side by side`, path: DISK_TESTS, needs: VM_RUN_NEEDS * runs }));
  }
  await runSteps(steps, { commands: localCommands(process.env) }, terminalReporter({ write: (text: string) => process.stdout.write(text) }));
}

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
