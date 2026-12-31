import { relative, resolve } from 'node:path';
import { setupStepNow } from '@koala/environments/testing';
import { limitAsked } from '../lib/stuck.js';
import { stuckSaid, watchStuck, withHeldOpen, type StuckWatch } from '../lib/stuck-watch.js';
import { keepTook, usualOfRun } from '../lib/timing-record.js';
import { SETUP_FLAT_AT_LEAST, SETUP_LIMIT_ASKED, setupWhat, teardownWhat } from '../lib/timings.js';
import { setupKeyOf } from './failure-reporter.js';
import { keepStopped } from './stuck-verdicts.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

export interface SetupOf { name: string; config: { root: string } }

type Part = 'setup' | 'teardown';

interface Watching { watch: StuckWatch; started: number; record: string }

const WATCHES = Symbol.for('koala.globalSetupWatches');

type Holder = Record<typeof WATCHES, Record<Part, Map<string, Watching>> | undefined>;

const watches = (part: Part): Map<string, Watching> => ((globalThis as unknown as Holder)[WATCHES] ??= { setup: new Map(), teardown: new Map() })[part];

const WHAT: Record<Part, (layer: string, step: string | undefined) => string> = { setup: setupWhat, teardown: teardownWhat };

export const setupRecordOf = (project: SetupOf): string => [relative(CHECKOUT, project.config.root), project.name].filter(Boolean).join(' ');

function start(part: Part, project: SetupOf, env: NodeJS.ProcessEnv): void {
  const record = setupRecordOf(project);
  const usual = usualOfRun(env);
  const limit = limitAsked(SETUP_LIMIT_ASKED, env[SETUP_LIMIT_ASKED]);
  const watch = watchStuck({
    watched: { what: () => WHAT[part](project.name, setupStepNow()), usual: () => usual(part, record), flatAtLeast: SETUP_FLAT_AT_LEAST, ...(limit ? { limit } : {}) },
    roots: () => [process.pid],
    say: (line) => { process.stderr.write(`\n${line}\n`); },
    ended: (ended) => {
      const told = withHeldOpen(ended);
      process.stderr.write(`\n${stuckSaid(told)}\n`);
      keepStopped(env, setupKeyOf(relative(CHECKOUT, project.config.root), project.name), told);
      process.exit(1);
    },
  });
  watches(part).set(project.name, { watch, started: performance.now(), record });
}

function end(part: Part, layer: string, env: NodeJS.ProcessEnv, finished: boolean): void {
  const one = watches(part).get(layer);
  if (!one) return;
  one.watch.stop();
  watches(part).delete(layer);
  if (finished) keepTook(env, part, one.record, (performance.now() - one.started) / 1000);
}

export const startSetupLimit = (project: SetupOf, env: NodeJS.ProcessEnv = process.env): void => start('setup', project, env);

export const endSetupLimit = (layer: string, finished: boolean, env: NodeJS.ProcessEnv = process.env): void => end('setup', layer, env, finished);

export const startTeardownLimit = (project: SetupOf, env: NodeJS.ProcessEnv = process.env): void => start('teardown', project, env);

export const endTeardownLimit = (layer: string, env: NodeJS.ProcessEnv = process.env): void => end('teardown', layer, env, true);
