import { setupStepNow } from '@koala/environments/testing';
import { SETUP_LIMIT_ASKED, setupLimitAsked, setupStoppedLine, teardownStoppedLine } from '../lib/timings.js';

const LIMITS = Symbol.for('koala.globalSetupLimits');

type Holder = Record<typeof LIMITS, Map<string, NodeJS.Timeout> | undefined>;

const limits = (): Map<string, NodeJS.Timeout> => ((globalThis as unknown as Holder)[LIMITS] ??= new Map());

export function startSetupLimit(layer: string, env: NodeJS.ProcessEnv = process.env): void {
  const seconds = setupLimitAsked(env[SETUP_LIMIT_ASKED]);
  const limit = setTimeout(() => {
    process.stderr.write(`\n${setupStoppedLine(layer, seconds, setupStepNow())}\n`);
    process.exit(1);
  }, seconds * 1000);
  limits().set(layer, limit);
}

export function endSetupLimit(layer: string): void {
  clearTimeout(limits().get(layer));
  limits().delete(layer);
}

const TEARDOWN_LIMITS = Symbol.for('koala.globalTeardownLimits');

type TeardownHolder = Record<typeof TEARDOWN_LIMITS, Map<string, NodeJS.Timeout> | undefined>;

const teardownLimits = (): Map<string, NodeJS.Timeout> => ((globalThis as unknown as TeardownHolder)[TEARDOWN_LIMITS] ??= new Map());

export function startTeardownLimit(layer: string, env: NodeJS.ProcessEnv = process.env): void {
  const seconds = setupLimitAsked(env[SETUP_LIMIT_ASKED]);
  const limit = setTimeout(() => {
    process.stderr.write(`\n${teardownStoppedLine(layer, seconds, setupStepNow())}\n`);
    process.exit(1);
  }, seconds * 1000);
  teardownLimits().set(layer, limit);
}

export function endTeardownLimit(layer: string): void {
  clearTimeout(teardownLimits().get(layer));
  teardownLimits().delete(layer);
}
