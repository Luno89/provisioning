import { appendFileSync, closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { saidBeside } from '../lib/at-once.js';
import { watchQuiet } from '../lib/quiet-watch.js';
import { GROUP } from '../lib/test-runs.js';
import { relative, resolve } from 'node:path';
import { limitAsked, type PersonsLimit } from '../lib/stuck.js';
import { LAYER_LIMIT_ASKED, OVER_BUDGET, tierOf } from '../lib/timings.js';
import type { TestRun } from '@koala/environments';
import { runLayerProcess } from '../tiers/layer-process.js';
import type { Leftovers } from '../tiers/sweep.js';
import { FAILED_NAMES, type LayerRun } from './artifacts.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

export interface GatherLayer { folder: string; script: string; log: string; env: NodeJS.ProcessEnv; parent: TestRun; leftovers: Leftovers; limit?: PersonsLimit; limitClock?: () => number }

export async function gatherLayer(one: GatherLayer): Promise<LayerRun> {
  const layer = tierOf(one.script.slice('test:'.length));
  const failedNames = `${one.log}.failed`;
  const overNames = `${one.log}.over`;
  rmSync(failedNames, { force: true });
  rmSync(overNames, { force: true });
  const started = Date.now();
  const output = openSync(one.log, 'w');
  const watch = one.env[GROUP] ? undefined : watchQuiet({ progress: true, said: saidBeside(one.log) });
  let ended;
  try {
    ended = await runLayerProcess({ layer, workspace: `${relative(CHECKOUT, one.folder)}, gathered`, limit: one.limit ?? limitAsked(LAYER_LIMIT_ASKED, one.env[LAYER_LIMIT_ASKED]), limitClock: one.limitClock, command: 'npm', args: ['run', one.script], cwd: one.folder, env: { ...one.env, ...(watch?.env ?? {}), [FAILED_NAMES]: failedNames, [OVER_BUDGET]: overNames }, stdio: ['ignore', output, output], parent: one.parent, leftovers: one.leftovers });
  } finally {
    watch?.stop();
    closeSync(output);
    await watch?.ended;
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  const over = existsSync(overNames) ? readFileSync(overNames, 'utf8') : '';
  if ('stopped' in ended) {
    appendFileSync(one.log, `\n${ended.stopped}\n`);
    return { seconds, passed: false, failed: `${ended.stopped}\n`, over, log: one.log };
  }
  return { seconds, passed: ended.code === 0, failed: existsSync(failedNames) ? readFileSync(failedNames, 'utf8') : '', over, log: one.log };
}
