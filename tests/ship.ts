import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { argsOfStep, CHECKS_STEP, HOTFIX, HOTFIX_STEPS, SHIP_STEPS, checkedThrough, checksToRun, failuresSaid, passedUnchanged, scopeSaid, shipPlan, shipRun, type GateStep, type StepFailed, type StepPassed, shortName, stillToRun, ignoredRefusal, judgeVulnerabilities, leaksRefusal, shippedThrough, takeNowLines, waitingLines } from './lib/gates.js';
import { shipPlanSince } from './lib/gate-since.js';
import { changeBetween } from './coupling/impact.js';
import { plannedRerun } from './coupling/rerun.js';
import { foldStagedIn } from './coupling/judging.js';
import { e2eEnv, shipChecks } from './lib/e2e-env.js';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ANSWERS } from './alignment/answers.js';
import { currentDrift } from './alignment/drift-run.js';
import { gateOf, gateRefusal } from './alignment/gate.js';
import { changedNow, codeCommitOf, commitLedger, devStackProblem, freshDevStack, git, ignoredIn, leaksIn, minutesSince, reportSlower, npmPublishTimes, pushedGates, readRecord, runSteps, vulnerabilitiesIn, writeRecord } from './lib/gate-runs.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const PUSH = !process.argv.includes('--no-push');
const HOTFIXING = process.argv.includes(HOTFIX);
const stepAt = process.argv.indexOf('--step');
const ONLY = stepAt >= 0 ? process.argv[stepAt + 1] : undefined;
const NAMED_CHECKS = stepAt >= 0 ? process.argv.slice(stepAt + 2).flatMap((arg) => arg.split(',')).filter(Boolean) : [];

async function main(): Promise<void> {
  if (stepAt >= 0 && (!ONLY || HOTFIXING)) throw new Error(`name one step to run: ${SHIP_STEPS.map((step) => shortName(step.script)).join(', ')}`);
  const branch = git(REPO, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') throw new Error(`ship runs on main, and this checkout is on ${branch}`);
  const changed = changedNow(REPO);
  if (changed.length > 0) throw new Error(`commit or set aside what is not committed first: ${changed.join(', ')}`);
  console.log('━━ what main carries that .gitignore lists, and Gitleaks over the commits it adds');
  const ignored = ignoredRefusal(ignoredIn(REPO, 'HEAD'));
  if (ignored) throw new Error(`main ${ignored}`);
  const leaks = leaksRefusal(leaksIn(REPO, 'origin/main..HEAD'));
  if (leaks) throw new Error(`main: ${leaks}`);
  console.log('━━ known vulnerabilities in the packages (osv-scanner) and when each fix was published');
  const advisories = judgeVulnerabilities(vulnerabilitiesIn(REPO), npmPublishTimes(REPO), new Date());
  for (const line of takeNowLines(advisories.due)) console.log(`to take now: ${line}`);
  for (const line of waitingLines(advisories.waiting)) console.log(`waiting: ${line}`);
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
    if (ran.failed.length > 0) throw new Error(`${commit.slice(0, 12)} is not shipped as a hotfix:\n${failuresSaid(ran.failed)}`);
    const steps = ran.passed;
    writeRecord(REPO, { ...record, shipped: { at: new Date().toISOString(), steps, hotfix: true } });
    console.log(`\n✓ ${commit.slice(0, 12)} shipped as a hotfix in ${minutesSince(started)} min`);
  } else {
    const passedOnCommit = checkedThrough(gates);
    if (!ONLY) {
      console.log('━━ what the live suites ran on runs before, kept for placing a change');
      const folded = foldStagedIn(REPO);
      console.log(`  ${folded.runs} runs kept from ${folded.ended} folders`);
    }
    const scopes = ONLY ? {} : shipPlanSince(REPO, commit, (base) => {
      const planned = plannedRerun(changeBetween(REPO, base, commit));
      return planned.full ? planned : { full: false, files: planned.files.length, of: planned.of };
    });
    if (!ONLY) {
      console.log('━━ what each step runs, from the nearest commit it passed on; a failure is never carried');
      for (const step of SHIP_STEPS) if (!passedOnCommit.some((passed) => passed.script === step.script)) console.log(`  ${shortName(step.script)}: ${scopeSaid(scopes[step.script]!)}`);
    }
    const unchanged = passedUnchanged(SHIP_STEPS, scopes, passedOnCommit, new Date().toISOString());
    const checked = [...passedOnCommit, ...unchanged];
    const run = shipRun(SHIP_STEPS, checked, ONLY);
    if ('refused' in run) throw new Error(run.refused);
    const passedBefore = SHIP_STEPS.filter((step) => !run.steps.includes(step)).map((step) => checked.find((passed) => passed.script === step.script)).filter((passed) => passed !== undefined);
    for (const passed of passedBefore) if (!unchanged.includes(passed)) console.log(`already passed on this commit: ${passed.name}`);
    console.log(`${ONLY ? 'run' : 'ship'} ${commit.slice(0, 12)}: ${run.steps.length} of ${SHIP_STEPS.length} steps, the tiers first, then the live suites against the dev stack running this checkout. Leave the checkout as it is until this ends; work elsewhere.`);
    const started = Date.now();
    const code = codeCommitOf(REPO, commit);
    const codeRecord = readRecord(REPO, code) ?? { commit: code };
    let kept = [...passedBefore.filter((passed) => !run.steps.some((step) => step.script === passed.script))];
    if (unchanged.length > 0) writeRecord(REPO, { ...codeRecord, checked: kept });
    const checksFile = join(REPO, 'tests', '.gate-checks.json');
    const checksBefore = codeRecord.checks ?? [];
    let checksKept = [...checksBefore];
    const checksNow = checksToRun(shipChecks(), checksBefore, NAMED_CHECKS);
    if ('refused' in checksNow) throw new Error(checksNow.refused);
    if (NAMED_CHECKS.length > 0 && shortName(ONLY ?? '') !== shortName(CHECKS_STEP)) throw new Error(`only ${shortName(CHECKS_STEP)} takes checks to run`);
    const checksStep = run.steps.find((step) => step.script === CHECKS_STEP);
    if (checksStep && checksNow.checks.length === 0) {
      console.log(`every mechanics check already passed on this commit: ${checksStep.name}`);
      run.steps.splice(run.steps.indexOf(checksStep), 1);
      kept = [...kept, { name: checksStep.name, script: CHECKS_STEP, minutes: 0 }];
      writeRecord(REPO, { ...codeRecord, checked: kept, checks: checksKept });
    } else if (checksStep) {
      console.log(`mechanics checks to run: ${checksNow.checks.length}, ${checksBefore.length} of ${shipChecks().length} passed on this commit already`);
    }
    const keepChecks = (): void => {
      if (!existsSync(checksFile)) return;
      const passed = JSON.parse(readFileSync(checksFile, 'utf8')) as string[];
      rmSync(checksFile);
      checksKept = [...new Set([...checksKept, ...passed])];
      writeRecord(REPO, { ...codeRecord, checked: kept, checks: checksKept });
      console.log(`mechanics checks passed on this commit: ${checksKept.length} of ${shipChecks().length}`);
    };
    let failures: StepFailed[] = (codeRecord.failed ?? []).filter((failed) => !run.steps.some((step) => step.script === failed.script));
    const keepRecord = (): void => writeRecord(REPO, { ...codeRecord, checked: kept, checks: checksKept, ...(failures.length > 0 ? { failed: failures } : {}) });
    const hooks = {
      envFor: (step: GateStep) => step.script === CHECKS_STEP ? { CHECKS_LIVE_SCENARIOS: checksNow.checks.join(','), KOALA_GATE_CHECKS: checksFile } : {},
      argsFor: (step: GateStep) => argsOfStep(step, scopes[step.script]),
      onEnd: (step: GateStep) => { if (step.script === CHECKS_STEP) keepChecks(); },
      onPass: (ran: StepPassed) => {
        if (ran.script === CHECKS_STEP && shipChecks().some((check) => !checksKept.includes(check))) return;
        const scope = scopes[ran.script];
        const passed = scope ? { ...ran, scope } : ran;
        kept = [...kept.filter((step) => step.script !== passed.script), passed];
        failures = failures.filter((failed) => failed.script !== passed.script);
        keepRecord();
      },
      onFail: (failed: StepFailed) => {
        failures = [...failures.filter((one) => one.script !== failed.script), failed];
        keepRecord();
      },
    };
    const plan = shipPlan(run.steps, ONLY);
    let stopped: string | undefined;
    if (plan.tiers.length > 0) {
      console.log('\n━━ the tiers, which need no dev stack');
      stopped = runSteps(REPO, commit, plan.tiers, {}, hooks).stopped;
    }
    if (plan.live.length > 0 && !stopped) {
      const stack = plan.freshStack ? await freshDevStack(REPO).then(() => devStackProblem(REPO), (err: unknown) => (err instanceof Error ? err.message : String(err))) : await devStackProblem(REPO);
      if (stack) {
        stopped = `the dev stack is not there to run the live suites against (${stack}), so the run stops here`;
      } else {
        console.log('\n━━ the live suites, against the dev stack, measuring what each runs');
        runSteps(REPO, commit, plan.live, e2eEnv(), hooks);
        const folded = foldStagedIn(REPO);
        console.log(`what the live suites ran is kept for placing the next change: ${folded.runs} runs`);
      }
    }
    reportSlower(REPO, commit);
    if (failures.length > 0 || stopped) {
      if (failures.length > 0) console.log(`\n${failuresSaid(failures)}`);
      if (stopped) console.log(`\n${stopped}; ${run.steps.filter((step) => !kept.some((passed) => passed.script === step.script) && !failures.some((failed) => failed.script === step.script)).map((step) => shortName(step.script)).join(', ')} did not run`);
      if (commitLedger(REPO, `The live ledger records ${commit.slice(0, 12)} failing ${failures.map((failed) => shortName(failed.script)).join(', ') || 'before its steps ran'}`)) console.log('the live ledger is committed on top');
      throw new Error(`${commit.slice(0, 12)} does not ship: fix every failure above, commit, and ship again; what failed runs again in full and only what the fix reaches runs besides`);
    }
    const left = stillToRun(SHIP_STEPS, kept);
    if (left.length > 0) {
      console.log(`\n✓ ${run.steps.map((step) => shortName(step.script)).join(', ')} passed on ${commit.slice(0, 12)} in ${minutesSince(started)} min; ship still needs ${left.map((step) => shortName(step.script)).join(', ')}`);
      if (commitLedger(REPO, `The live ledger records ${commit.slice(0, 12)} passing ${run.steps.map((step) => shortName(step.script)).join(', ')}`)) console.log('the live ledger is committed on top');
      return;
    }
    const steps = SHIP_STEPS.map((step) => kept.find((passed) => passed.script === step.script)!);
    const shipped = { at: new Date().toISOString(), steps };
    writeRecord(REPO, { ...codeRecord, checked: kept, checks: checksKept, shipped });
    console.log(`\n✓ ${commit.slice(0, 12)} shipped: ${steps.length} steps, ${run.steps.length} run now, in ${minutesSince(started)} min`);
    for (const step of steps) console.log(`  ${shortName(step.script)}: ${step.scope ? scopeSaid(step.scope) : 'ran in full'}`);
  }

  if (commitLedger(REPO, `The live ledger records ${commit.slice(0, 12)} passing ship`)) console.log('the live ledger is committed on top');
  if (!PUSH) {
    console.log('not pushed (--no-push)');
    return;
  }
  const pushed = spawnSync('git', ['push', 'origin', 'main'], { cwd: REPO, stdio: 'inherit' });
  if (pushed.status !== 0) throw new Error('git push failed');
}

main().catch((err: Error) => {
  console.error(`\n✗ ship: ${err.message}`);
  process.exit(1);
});
