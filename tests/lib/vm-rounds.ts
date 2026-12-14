import { succeeded } from '@koala/engine-core/processes';
import { hostContainers } from './dead-states.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAppImage } from './app-image.js';
import { changedNow, codeCommitOf, pushedGates, readRecord, runRounds, writeRecord } from './gate-runs.js';
import { checkedThrough, RELEASE_STEPS, roundEntriesOf, roundsOf, roundsSaid, stillToRun, vmSuiteRefusal, type GateStep, type StepPassed } from './gates.js';
import { here } from './processes.js';
import { STOPS } from './suite-contract.js';
import { runs } from './running-logs.js';

export interface VmSuite {
  script: string;
  memoryMB: number;
}

const VM_SCRIPTS = ['restore-live', 'mesh-live', 'routing-live', 'instance-live', 'root-metrics-live'];

export const VM_SUITES: readonly VmSuite[] = VM_SCRIPTS.map((script) => {
  const step = RELEASE_STEPS.find((one) => one.script === `test:${script}`);
  if (step?.memoryMB === undefined) throw new Error(`${script} is not a release step with its memory`);
  return { script, memoryMB: step.memoryMB };
});

export function availableMemoryMB(meminfo = readFileSync('/proc/meminfo', 'utf8')): number {
  const kb = /MemAvailable:\s+(\d+) kB/.exec(meminfo)?.[1];
  if (!kb) throw new Error('/proc/meminfo has no MemAvailable');
  return Math.floor(Number(kb) / 1024);
}

export function vmStepsToRun(selected: readonly GateStep[], already: readonly StepPassed[], fresh: boolean): GateStep[] {
  return fresh ? [...selected] : stillToRun(selected, already);
}

export function mergeChecked(already: readonly StepPassed[], passed: readonly StepPassed[]): StepPassed[] {
  return [...already.filter((before) => !passed.some((now) => now.script === before.script)), ...passed];
}

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const fresh = args.includes('--fresh');
  const picked = args.filter((arg) => arg !== '--fresh');
  const suites = picked.length ? VM_SUITES.filter((suite) => picked.includes(suite.script)) : VM_SUITES;
  const unknown = picked.filter((name) => !VM_SUITES.some((suite) => suite.script === name));
  if (unknown.length) throw new Error(`not VM suites: ${unknown.join(', ')} (known: ${VM_SUITES.map((suite) => suite.script).join(', ')})`);

  const commit = (await succeeded(here, { command: 'git', args: ['-C', REPO, 'rev-parse', 'HEAD'] })).trim();
  const gates = pushedGates(REPO, commit);
  const refused = suites.map((suite) => vmSuiteRefusal(`test:${suite.script}`, commit, gates, changedNow(REPO))).find((refusal) => refusal !== undefined);
  if (refused) throw new Error(refused);
  const selectedSteps = RELEASE_STEPS.filter((step) => suites.some((suite) => step.script === `test:${suite.script}`));
  const already = checkedThrough(gates);
  const steps = vmStepsToRun(selectedSteps, already, fresh);
  const skipped = selectedSteps.filter((step) => !steps.includes(step));
  if (skipped.length) console.log(`  already passed for ${commit.slice(0, 12)}: ${skipped.map((step) => step.script.replace(/^test:/, '')).join(', ')} (pass --fresh to rerun)`);
  if (steps.length === 0) {
    console.log('\nall requested VM suites already passed on this commit');
    process.exit(0);
  }
  const image = await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
  await hostContainers.tag(image, 'nowrinkles/app:dev');
  console.log(`  ${image} is nowrinkles/app:dev`);

  const available = availableMemoryMB();
  const rounds = roundsOf(roundEntriesOf(steps), available);
  console.log(`${available} MB available: ${rounds.length} round${rounds.length === 1 ? '' : 's'}: ${roundsSaid(rounds)}`);

  for (const signal of STOPS) process.on(signal, () => { runs.stopAll(signal); });
  const results = await runRounds(REPO, commit, rounds, {});
  const passed = results.filter((result) => result.passed).map((result) => ({ name: result.step.name, script: result.step.script, minutes: result.minutes, at: new Date().toISOString() }));
  if (passed.length > 0) {
    const code = codeCommitOf(REPO, commit);
    const record = readRecord(REPO, code) ?? { commit: code };
    writeRecord(REPO, { ...record, checked: mergeChecked(record.checked ?? already, passed) });
  }

  const stoppedBy = runs.stoppedBy();
  if (stoppedBy) console.log(`\nstopped by ${stoppedBy}; what each run in flight had said is kept at the end of its log`);
  console.log('\n| Suite | Result | Minutes |\n|---|---|---|');
  for (const result of results) console.log(`| ${result.step.script} | ${result.passed ? 'passed' : result.notRun ?? 'failed'} | ${result.minutes} |`);
  const failed = results.filter((result) => !result.passed);
  console.log(failed.length ? `\n${failed.length} of ${results.length} failed` : `\nall ${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
