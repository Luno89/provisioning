import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { argsOfStep, bookingHooks, shippedByRecord, failedThrough, HOTFIX, HOTFIX_STEPS, ledgerMessage, SHIP_LEDGER_FILES, SHIP_STEPS, checkedThrough, failuresSaid, passedUnchanged, scopeSaid, shipRun, type GateStep, type StepBook, type StepFailed, shortName, stillToRun, ignoredRefusal, leaksRefusal, shippedThrough, takeNowLines, waitingLines } from './lib/gates.js';
import { shipPlanSince, tierPlannerOf } from './lib/gate-since.js';
import { ANSWERS } from './alignment/answers.js';
import { currentDrift } from './alignment/drift-run.js';
import { gateOf, gateRefusal } from './alignment/gate.js';
import { minutesSince } from './lib/app-image.js';
import { slowUnder, STOP_AT_FIRST_FLAG } from './lib/at-once.js';
import { FAILURES_FILE } from './lib/audits.js';
import { layersOfStep, startLongRunHere } from './tiers/failed-first.js';
import { sweptAfter } from './lib/leftovers-sweep.js';
import { summarising, summaryRows, summarySaid, withSummary } from './lib/run-summary.js';
import { carriedLine, changedNow,codeCommitOf, commitLedger, gateEnv, gateLogsOf, git, ignoredIn, leaksIn, pushedGates, readRecord, runSteps, timingOf, vulnerabilityCheck, writeRecord } from './lib/gate-runs.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const PUSH = !process.argv.includes('--no-push');
const HOTFIXING = process.argv.includes(HOTFIX);
const stepAt = process.argv.indexOf('--step');
const ONLY = stepAt >= 0 ? process.argv[stepAt + 1] : undefined;
const commitAt = process.argv.indexOf('--commit');
const NAMED = commitAt >= 0 ? process.argv[commitAt + 1] : undefined;

async function main(): Promise<void> {
  if (stepAt >= 0 && (!ONLY || HOTFIXING)) throw new Error(`name one step to run: ${SHIP_STEPS.map((step) => shortName(step.script)).join(', ')}`);
  const branch = git(REPO, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') throw new Error(`ship runs on main, and this checkout is on ${branch}`);
  const changed = changedNow(REPO);
  if (changed.length > 0) throw new Error(`commit or set aside what is not committed first: ${changed.join(', ')}`);
  if (commitAt >= 0) {
    if (!NAMED || ONLY || HOTFIXING || PUSH) throw new Error('--commit <sha> marks an earlier commit on main shipped from its own record: name the commit, with --no-push and nothing else');
    const named = git(REPO, ['rev-parse', `${NAMED}^{commit}`]);
    try { git(REPO, ['merge-base', '--is-ancestor', named, 'main']); } catch { throw new Error(`${named.slice(0, 12)} is not on main`); }
    const ignoredThere = ignoredRefusal(ignoredIn(REPO, named));
    if (ignoredThere) throw new Error(`${named.slice(0, 12)} ${ignoredThere}`);
    const leaksThere = leaksRefusal(leaksIn(REPO, `origin/main..${named}`));
    if (leaksThere) throw new Error(`${named.slice(0, 12)}: ${leaksThere}`);
    const namedGates = pushedGates(REPO, named);
    const namedRecord = readRecord(REPO, named) ?? { commit: named };
    const had = shippedThrough(namedGates);
    if (had) { console.log(`${named.slice(0, 12)} already shipped at ${had.at}`); return; }
    const judged = shippedByRecord(checkedThrough(namedGates), failedThrough(namedGates), new Date().toISOString());
    if ('refused' in judged) throw new Error(`${named.slice(0, 12)} is not shipped: ${judged.refused}`);
    writeRecord(REPO, { ...namedRecord, shipped: judged.shipped });
    console.log(`✓ ${named.slice(0, 12)} shipped from its own record: every step of the merge lane passed on it (${judged.shipped.steps.map((step) => `${shortName(step.script)} at ${step.at ?? 'unknown'}`).join(', ')}); nothing ran now`);
    return;
  }
  console.log('━━ what main carries that .gitignore lists, and Gitleaks over the commits it adds');
  const ignored = ignoredRefusal(ignoredIn(REPO, 'HEAD'));
  if (ignored) throw new Error(`main ${ignored}`);
  const leaks = leaksRefusal(leaksIn(REPO, 'origin/main..HEAD'));
  if (leaks) throw new Error(`main: ${leaks}`);
  console.log('━━ known vulnerabilities in the packages (osv-scanner) and when each fix was published');
  const checked = vulnerabilityCheck(REPO);
  if ('refused' in checked) throw new Error(`main ${checked.refused}`);
  for (const line of takeNowLines(checked.advisories.due)) console.log(`to take now: ${line}`);
  for (const line of waitingLines(checked.advisories.waiting)) console.log(`waiting: ${line}`);
  if (checked.carriedFrom) console.log(carriedLine(checked.carriedFrom, new Date()));
  if (!HOTFIXING) console.log('━━ where the code and what was agreed part (drift)');
  const drifting = HOTFIXING ? undefined : gateRefusal(gateOf((await currentDrift(REPO)).findings, ANSWERS));
  if (drifting) throw new Error(drifting);

  const commit = git(REPO, ['rev-parse', 'HEAD']);
  const record = readRecord(REPO, commit) ?? { commit };
  const gates = pushedGates(REPO, commit);
  const already = ONLY ? undefined : shippedThrough(gates);
  if (already) {
    console.log(`${commit.slice(0, 12)} already shipped at ${already.at}`);
    if (!record.shipped) writeRecord(REPO, { ...record, shipped: already });
  } else if (HOTFIXING) {
    console.log(`ship ${commit.slice(0, 12)} as a hotfix: the typecheck only, no suites`);
    const started = Date.now();
    const ran = runSteps(REPO, commit, HOTFIX_STEPS, {});
    if (ran.failed.length > 0) throw new Error(`${commit.slice(0, 12)} is not shipped as a hotfix:\n${failuresSaid(ran.failed, 'this commit ships')}`);
    const steps = ran.passed;
    writeRecord(REPO, { ...record, shipped: { at: new Date().toISOString(), steps, hotfix: true } });
    console.log(`\n✓ ${commit.slice(0, 12)} shipped as a hotfix in ${minutesSince(started)} min`);
  } else {
    const passedOnCommit = checkedThrough(gates);
    const scopes = ONLY ? {} : shipPlanSince(REPO, commit, tierPlannerOf(REPO, commit));
    if (!ONLY) {
      console.log('━━ what each step runs, from the nearest commit it passed on; a failure is never carried');
      for (const step of SHIP_STEPS) if (!passedOnCommit.some((passed) => passed.script === step.script)) console.log(`  ${shortName(step.script)}: ${scopeSaid(scopes[step.script]!)}`);
    }
    const unchanged = passedUnchanged(SHIP_STEPS, scopes, passedOnCommit, new Date().toISOString());
    const checked = [...passedOnCommit, ...unchanged];
    const run = shipRun(SHIP_STEPS, checked, ONLY, failedThrough(gates));
    if ('refused' in run) throw new Error(run.refused);
    const passedBefore = SHIP_STEPS.filter((step) => !run.steps.includes(step)).map((step) => checked.find((passed) => passed.script === step.script)).filter((passed) => passed !== undefined);
    for (const passed of passedBefore) if (!unchanged.includes(passed)) console.log(`already passed on this commit: ${passed.name}`);
    console.log(`${ONLY ? 'run' : 'ship'} ${commit.slice(0, 12)}: ${run.steps.length} of ${SHIP_STEPS.length} steps of the merge lane; the live and VM suites are the soak's, which runs each night on the head of main. Leave the checkout as it is until this ends; work elsewhere.`);
    const start = startLongRunHere(ONLY ? `this run of ${ONLY}` : 'this ship', process.argv.includes(STOP_AT_FIRST_FLAG), ONLY ? layersOfStep(run.steps[0]!.script) : undefined, { ...process.env, ...gateEnv(REPO, commit) });
    if ('stillFailing' in start) throw new Error(start.stillFailing);
    const started = Date.now();
    const code = codeCommitOf(REPO, commit);
    const codeRecord = readRecord(REPO, code) ?? { commit: code };
    let kept = [...passedBefore.filter((passed) => !run.steps.some((step) => step.script === passed.script))];
    if (unchanged.length > 0) writeRecord(REPO, { ...codeRecord, checked: kept });
    const book: StepBook = { kept, failed: (codeRecord.failed ?? []).filter((failed) => !run.steps.some((step) => step.script === failed.script)) };
    const booking = summarising('ship', bookingHooks(book, scopes, (now) => {
      kept = now.kept;
      failures = now.failed;
      writeRecord(REPO, { ...(readRecord(REPO, code) ?? codeRecord), checked: kept, failed: failures.length > 0 ? failures : undefined });
    }), (line) => console.log(`\n━━ ${line}`));
    let failures: StepFailed[] = book.failed;
    let stopped: string | undefined;
    const logs = gateLogsOf(REPO, 'ship');
    const summary =(ended: string | undefined): string => `\n${summarySaid('ship', commit, summaryRows(ONLY ? run.steps : SHIP_STEPS, { kept, failed: failures }, booking.ran(), { commit, ...(ended === undefined ? {} : { ended }), ...(stopped === undefined ? {} : { stopped }) }), minutesSince(started), [...timingOf(REPO, commit, logs), `all each step said: ${logs}`, `every failed test with why: ${FAILURES_FILE}`], slowUnder(logs))}`;
    await withSummary(async () => {
      stopped = runSteps(REPO, commit, run.steps, {}, { ...booking, logs, stopAtFirst: start.stopAtFirst, argsFor: (step: GateStep) => argsOfStep(step, scopes[step.script]) }).stopped;
    }, summary, console.log);
    if (failures.length > 0 || stopped) {
      if (stopped) console.log(`\n${stopped}; ${run.steps.filter((step) => !kept.some((passed) => passed.script === step.script) && !failures.some((failed) => failed.script === step.script)).map((step) => shortName(step.script)).join(', ')} did not run`);
      if (commitLedger(REPO, ledgerMessage(commit, 'ship', failures.length > 0 ? failures.map((failed) => failed.script) : undefined), SHIP_LEDGER_FILES)) console.log('the live ledger is committed on top');
      throw new Error(`${commit.slice(0, 12)} does not ship: fix every failure above, commit, and ship again; what failed runs again in full and only what the fix reaches runs besides`);
    }
    const left = stillToRun(SHIP_STEPS, kept);
    if (left.length > 0) {
      console.log(`\n✓ ${run.steps.map((step) => shortName(step.script)).join(', ')} passed on ${commit.slice(0, 12)} in ${minutesSince(started)} min; ship still needs ${left.map((step) => shortName(step.script)).join(', ')}`);
      if (commitLedger(REPO, ledgerMessage(commit, 'ship', [], run.steps.map((step) => step.script)), SHIP_LEDGER_FILES)) console.log('the live ledger is committed on top');
      return;
    }
    const steps = SHIP_STEPS.map((step) => kept.find((passed) => passed.script === step.script)!);
    const shipped = { at: new Date().toISOString(), steps };
    writeRecord(REPO, { ...(readRecord(REPO, code) ?? codeRecord), checked: kept, shipped });
    console.log(`\n✓ ${commit.slice(0, 12)} shipped: ${steps.length} steps, ${run.steps.length} run now, in ${minutesSince(started)} min`);
    for (const step of steps) console.log(`  ${shortName(step.script)}: ${step.scope ? scopeSaid(step.scope) : 'ran in full'}`);
  }

  if (commitLedger(REPO, ledgerMessage(commit, 'ship', []), SHIP_LEDGER_FILES)) console.log('the live ledger is committed on top');
  if (!PUSH) {
    console.log('not pushed (--no-push)');
    return;
  }
  const pushed = spawnSync('git', ['push', 'origin', 'main'], { cwd: REPO, stdio: 'inherit' });
  if (pushed.status !== 0) throw new Error('git push failed');
}

sweptAfter('ship', REPO, main).catch((err: Error) => {
  console.error(`\n✗ ship: ${err.message}`);
  process.exit(1);
});
