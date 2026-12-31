import { ROOT } from './artifacts.js';
import { changeSince, everyPathOf } from './impact.js';
import { planReached, reachedSaid, runReached, sinceAsked } from './reached.js';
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

async function reached(ref: string): Promise<number> {
  const { base, change } = changeSince(ROOT, ref);
  const changed = everyPathOf(change);
  if (changed.length === 0) {
    say(`nothing changed since ${ref} (${base.slice(0, 12)}), so nothing runs`);
    return 0;
  }
  say('placing the change on the code graph; a checkout without one builds it first, which takes minutes');
  const planning = planningHere();
  say('reading every kept proof for the test files that ran what changed');
  const usual = usualOfRun(process.env);
  const plan = planReached({
    ...planning,
    change,
    suites: suitesReaching(ROOT, base, changed),
    wholeCheckout: wholeCheckoutIn(planning.planned),
    ran: ranHere(ROOT, planning.graph, change),
    before: (file) => git(ROOT, ['show', `${base}:${file}`]),
    setups: await setupStartsHere(),
    usual: (test) => usual('file', test)?.seconds,
  });
  for (const line of reachedSaid(plan, `${ref} (${base.slice(0, 12)})`)) say(line);
  if (plan.layers.length === 0) return 0;
  if (!binariesThere()) return 1;
  await holdTimedLock({ folder: timedLockFolder(process.env), worktree: ROOT, command: 'test:reached', env: process.env, say });
  startByHandHere('the run of what the change reaches', plan.layers.map(({ layer }) => layer));
  return runReached(plan, reachedWorld(new Set(changed)));
}

const asked = sinceAsked(process.argv.slice(2));
if ('refused' in asked) {
  console.error(asked.refused);
  process.exitCode = 1;
} else {
  process.exitCode = await reached(asked.ref);
}
