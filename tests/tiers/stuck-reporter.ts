import { relative, resolve } from 'node:path';
import type { Reporter, TestCase, TestModule, TestSuite, Vitest } from 'vitest/node';
import { sayAtOnce } from '../lib/at-once.js';
import { readTree, type Roots } from '../lib/process-tree.js';
import { limitAsked, processKey, type Watched } from '../lib/stuck.js';
import { stuckSaid, watchStuck, type Activity, type Ended, type StuckWatch } from '../lib/stuck-watch.js';
import { runsDir, workerOf, type WorkerAt } from '../lib/test-runs.js';
import { usualOfRun } from '../lib/timing-record.js';
import { FLAT_AT_LEAST, TEST_LIMIT_ASKED, tierOf, type TimedKind } from '../lib/timings.js';
import { keepStopped, stoppedThisRun } from './stuck-verdicts.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

export const NO_CLOSE_CLOCK = 2 ** 31 - 1;

const fileOf = (module: TestModule): string => relative(ROOT, module.moduleId);

export interface TestDoing { doing: string; name: string }

export interface Doing { key: string; what: string; record?: { kind: TimedKind; name: string } }

export function doingOf(file: string, tests: Iterable<TestDoing>, at: WorkerAt | undefined, started: boolean): Doing {
  if (!at) return started ? { key: 'done', what: `${file}, after its last test` } : { key: 'loading', what: `${file}, while it loads` };
  if (at.doing === 'loading') return { key: 'loading', what: `${file}, while it loads` };
  const key = `${at.doing} ${at.since}`;
  if (at.doing === 'beforeAll') return { key, what: `${file} > beforeAll`, record: { kind: 'hook', name: `${file} > beforeAll` } };
  for (const test of tests) if (test.doing === at.doing) return { key, what: `${file} > ${test.name}`, record: { kind: 'test', name: `${file} > ${test.name}` } };
  return { key, what: at.doing.endsWith('afterAll') ? `${file}, in ${at.doing}` : `${file}, ${at.doing}` };
}

const suitesOf = (entity: TestCase | TestSuite): string[] => (entity.parent.type === 'suite' ? [...suitesOf(entity.parent), entity.parent.name] : []);

function* testsOf(module: TestModule): Generator<TestDoing> {
  for (const test of module.children.allTests()) yield { doing: [...suitesOf(test), test.name].join(' › '), name: test.fullName };
}

function stopTree(pid: number, but?: number): void {
  for (const one of [...readTree([pid]).processes].reverse()) {
    if (one.pid === but) continue;
    try {
      process.kill(one.pid, 'SIGKILL');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  }
}

export default class StuckReporter implements Reporter {
  private readonly usual = usualOfRun(process.env);
  private readonly limit = limitAsked(TEST_LIMIT_ASKED, process.env[TEST_LIMIT_ASKED]);
  private readonly watches = new Map<string, StuckWatch>();
  private readonly collected = new Map<string, TestModule>();

  onInit(vitest: Vitest): void {
    (vitest.config as { teardownTimeout: number }).teardownTimeout = NO_CLOSE_CLOCK;
  }

  onTestModuleQueued(module: TestModule): void {
    if (this.watches.has(module.id)) return;
    const before = new Set(readTree([process.pid]).processes.filter((one) => one.pid !== process.pid).map(processKey));
    let seen: number | undefined;
    const worker = (): WorkerAt | undefined => {
      const at = workerOf(runsDir(), process.pid, module.id, module.moduleId);
      if (at) seen = at.pid;
      return at;
    };
    const roots = (): Roots => {
      const at = worker();
      const pid = at?.pid ?? seen;
      if (pid === undefined) return { trees: [process.pid], redraws: [process.pid], without: before };
      return at?.doing === 'loading' ? { trees: [pid], alone: [process.pid], redraws: [process.pid] } : { trees: [pid] };
    };
    const activity = (): Activity => {
      const at = worker();
      const doing = doingOf(fileOf(module), testsOf(this.collected.get(module.id) ?? module), at, seen !== undefined);
      const { record } = doing;
      const watched: Watched = {
        what: () => doing.what,
        usual: () => (record ? this.usual(record.kind, record.name) : undefined),
        flatAtLeast: FLAT_AT_LEAST[tierOf(module.project.name)],
        ...(this.limit ? { limit: this.limit } : {}),
      };
      return { key: doing.key, watched, ...(at && record ? { since: at.since } : {}) };
    };
    this.watches.set(module.id, watchStuck({
      watched: activity,
      roots,
      say: (line) => console.error(`\n${line}`),
      ended: (ended) => this.stop(module, worker()?.pid ?? seen, ended),
    }));
  }

  onTestModuleCollected(module: TestModule): void {
    this.collected.set(module.id, module);
  }

  onTestModuleEnd(module: TestModule): void {
    this.watches.get(module.id)?.stop();
    this.watches.delete(module.id);
    this.collected.delete(module.id);
  }

  onTestRunEnd(): void {
    for (const watch of this.watches.values()) watch.stop();
    this.watches.clear();
    this.collected.clear();
  }

  private stop(module: TestModule, worker: number | undefined, ended: Ended): void {
    this.watches.delete(module.id);
    if (worker !== undefined && readTree([worker]).processes.length === 0) return;
    sayAtOnce({ lines: stuckSaid(ended).split('\n') }, process.env);
    if (worker !== undefined) {
      stoppedThisRun().push({ name: fileOf(module), ended, worker: true });
      stopTree(worker);
      return;
    }
    keepStopped(process.env, fileOf(module), ended);
    console.error(`\n${fileOf(module)} had no process of its own yet, so the whole run is stopped`);
    stopTree(process.pid, process.pid);
    process.exit(1);
  }
}
