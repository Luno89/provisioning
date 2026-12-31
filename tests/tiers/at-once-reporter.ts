import { relative, resolve } from 'node:path';
import type { Reporter, TestModule, TestSpecification, Vitest } from 'vitest/node';
import { failedNow, muchSlower, SAID_AT_ONCE, sayAtOnce, saySlow, STOP_AT_FIRST } from '../lib/at-once.js';
import { dropCut, keepCut, runsDir } from '../lib/test-runs.js';
import { usualOfRun } from '../lib/timing-record.js';
import { SLOWER } from '../lib/timings.js';
import { blamed } from './failure-reporter.js';
import { cutRunAfter, runIsCut } from './whole-files.js';

const ROOT = resolve(import.meta.dirname, '..', '..');

export default class AtOnceReporter implements Reporter {
  private readonly usual = usualOfRun(process.env);
  private readonly ended = new Set<string>();
  private vitest: Vitest | undefined;
  private many = process.env[SAID_AT_ONCE] !== undefined;

  onInit(vitest: Vitest): void {
    this.vitest = vitest;
    const forget = (): void => dropCut(runsDir(), String(process.pid));
    forget();
    process.once('exit', forget);
  }

  onTestRunStart(specifications: readonly TestSpecification[]): void {
    this.many ||= specifications.length > 1;
  }

  onTestModuleEnd(module: TestModule): void {
    if (runIsCut()) return;
    this.ended.add(module.id);
    const file = relative(ROOT, module.moduleId);
    const seconds = module.diagnostic().duration / 1000;
    const slow = seconds < SLOWER.atLeastSeconds ? undefined : muchSlower(file, seconds, this.usual('file', file));
    if (slow !== undefined) saySlow(slow, process.env);
    if (module.state() !== 'failed') return;
    const stops = Boolean(process.env[STOP_AT_FIRST]);
    const { own, setup } = blamed(module);
    if (this.many) sayAtOnce({ lines: [...failedNow(file, [...own, ...setup]), ...(stops ? ['    the run ends here, at its first failure'] : [])] }, process.env);
    if (!stops) return;
    cutRunAfter(this.ended);
    keepCut(runsDir(), String(process.pid));
    void this.vitest?.cancelCurrentRun('test-failure');
  }
}
