import { ROOT, sourceOf } from './artifacts.js';
import { changeSince, everyPathOf } from './impact.js';
import { besideRuns, changedIn, foldedSaid, judgingGraph, keptProofsIn, refusalsWith, type Refusals } from './judging.js';
import { couldRun, planReached, reachedSaid, runReached, sinceAsked } from './reached.js';
import { reachedWorld } from './reached-world.js';
import { ranHere } from './ran-it.js';
import { planningHere, setupStartsHere } from './rerun.js';
import { wholeCheckoutIn } from './whole-checkout.js';
import { git } from '../lib/gate-runs.js';
import { suitesReaching } from '../lib/gate-since.js';
import { usualOfRun } from '../lib/timing-record.js';
import { binariesThere, startByHandHere } from '../tiers/failed-first.js';
import { holdTimedLock, timedLockFolder } from '../tiers/timed-lock.js';

const say = (line: string): void => console.log(line);
const started = Date.now();
const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)}s`;

async function reached(ref: string): Promise<number> {
  const { base, change } = changeSince(ROOT, ref);
  const changed = everyPathOf(change);
  if (changed.length === 0) {
    say(`nothing changed since ${ref} (${base.slice(0, 12)}), so nothing runs`);
    return 0;
  }
  say('placing the change on the code graph; a checkout without one builds it first, which takes minutes');
  const planning = planningHere();
  const source = sourceOf();
  const judging = judgingGraph(ROOT);
  const kept = keptProofsIn(ROOT, judging);
  foldedSaid(kept.folded).forEach(say);
  say(`placed in ${seconds(started)}; reading every kept proof for the test files that ran what changed`);
  const usual = usualOfRun(process.env);
  const plan = planReached({
    ...planning,
    change,
    suites: suitesReaching(ROOT, base, changed),
    wholeCheckout: wholeCheckoutIn(planning.planned),
    ran: ranHere(ROOT, planning.graph, change, kept.read()),
    before: (file) => git(ROOT, ['show', `${base}:${file}`]),
    setups: await setupStartsHere(),
    usual: (test) => usual('file', test)?.seconds,
  });
  for (const line of reachedSaid(plan, `${ref} (${base.slice(0, 12)})`)) say(line);
  say(`planned in ${seconds(started)}`);
  if (plan.layers.length > 0) {
    if (!binariesThere()) return 1;
    await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'test:reached', env: process.env, say });
    startByHandHere('the run of what the change reaches', plan.layers.map(({ layer }) => layer));
  }
  const beside = besideRuns(ROOT, judging);
  const judge = (toRun: readonly string[]): Refusals => {
    const from = Date.now();
    if (sourceOf() !== source) throw new Error('the code changed while its tests ran, so what they proved is not of the code as it is now: run test:reached again');
    foldedSaid(kept.foldNew()).forEach(say);
    const could = couldRun(plan, planning.graph, toRun);
    const refusals = refusalsWith(judging, { ...beside, runs: kept.runs().runs }, changedIn(change), (unit) => could(unit).map((test) => ({ test, layer: kept.layerOf(test) ?? 'unit' })));
    say(`judged in ${seconds(from)}`);
    return refusals;
  };
  return runReached(plan, reachedWorld(new Set(changed), judge));
}

const asked = sinceAsked(process.argv.slice(2));
if ('refused' in asked) {
  console.error(asked.refused);
  process.exitCode = 1;
} else {
  process.exitCode = await reached(asked.ref);
}
