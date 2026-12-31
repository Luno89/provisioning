import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { slowUnder, STOP_AT_FIRST_FLAG } from './lib/at-once.js';
import { hostContainers } from './lib/dead-states.js';
import { startLongRunHere } from './tiers/failed-first.js';
import { argsOfStep, bookingHooks, CHECKS_STEP, checkedThrough, checksToRun, ledgerMessage, LOWER_STEPS, passedUnchanged, roundEntriesOf, roundsOf, roundsSaid, RUN_LOG_FILES, scopeSaid, shortName, soakedThrough, soakRun, SOAK_STEPS, stillToRun, type GateStep, type StepBook, type StepPassed } from './lib/gates.js';
import { vmSuitesBeside } from './tiers/room.js';
import { soakPlanSince, tierPlannerOf } from './lib/gate-since.js';
import { memoryNow } from './lib/memory.js';
import { inItsOwnGroup, type SoakGroup } from './lib/own-group.js';
import { lastEndingSaid, soakBegun } from './lib/soak-ending.js';
import { buildAppImage, minutesSince } from './lib/app-image.js';
import { sweepLeftovers, sweptAfter } from './lib/leftovers-sweep.js';
import { foldStagedIn } from './coupling/judging.js';
import { e2eEnv, shipChecks } from './lib/e2e-env.js';
import { auditsOwed, changedNow, codeCommitOf, commitLedger, DEV_STACK_LOG, devStackProblem, freshDevStack, gateEnv, gateLogsOf, git, pushedGates, readRecord, runRounds, runSteps, timingOf, VM_LOGS, writeRecord } from './lib/gate-runs.js';
import { roundFailed, summarising, summaryRows, summarySaid, withSummary } from './lib/run-summary.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');

async function main(group: SoakGroup): Promise<void> {
  const changed = changedNow(REPO);
  if (changed.length > 0) throw new Error(`the soak runs on a commit, and this checkout carries what is not committed: ${changed.join(', ')}`);
  const commit = git(REPO, ['rev-parse', 'HEAD']);
  const code = codeCommitOf(REPO, commit);
  const gates = pushedGates(REPO, commit);
  const already = soakedThrough(gates);
  if (already) {
    console.log(`${commit.slice(0, 12)} already soaked at ${already.at}`);
    return;
  }
  const begun = soakBegun(readRecord(REPO, code) ?? { commit: code }, group, new Date().toISOString());
  const lastEnding = lastEndingSaid(begun);
  if (lastEnding !== undefined) console.log(lastEnding);
  const onRunning = (running: readonly string[]): void => { writeRecord(REPO, { ...(readRecord(REPO, code) ?? begun), soaking: { ...begun.soaking!, running } }); };
  writeRecord(REPO, begun);
  const start = startLongRunHere('the soak\'s lower steps', process.argv.includes(STOP_AT_FIRST_FLAG), undefined, { ...process.env, ...gateEnv(REPO, commit) });
  if ('stillFailing' in start) throw new Error(start.stillFailing);
  const previous = git(REPO, ['describe', '--tags', '--abbrev=0', '--match', 'v*', commit]);
  const started = Date.now();
  console.log(`soak ${commit.slice(0, 12)}: the merge lane's steps it has not passed, then the live suites against a fresh dev stack from this checkout, then the VM suites in rounds by free memory, carrying on past a failure. Leave the checkout as it is until this ends.`);

  console.log('━━ what Koala made on this computer that nothing uses any more');
  for (const line of (await sweepLeftovers(REPO, false)).lines) console.log(`  ${line}`);

  console.log('━━ what the live suites ran on runs before, kept for placing a change');
  const foldedBefore = foldStagedIn(REPO);
  console.log(`  ${foldedBefore.runs} runs kept from ${foldedBefore.ended} folders`);
  const passedOnCommit = checkedThrough(gates);
  const { lower, live, vm } = soakRun(passedOnCommit);
  const scopes = soakPlanSince(REPO, commit, tierPlannerOf(REPO, commit));
  console.log('━━ what each step runs, from the nearest commit it passed on; a failure is never carried');
  for (const step of [...lower, ...live, ...vm]) console.log(`  ${shortName(step.script)}: ${scopeSaid(scopes[step.script]!)}`);
  const unchanged = passedUnchanged([...lower, ...live, ...vm], scopes, passedOnCommit, new Date().toISOString());

  const codeRecord = readRecord(REPO, code) ?? { commit: code };
  const book: StepBook = { kept: [...passedOnCommit, ...unchanged], failed: (codeRecord.failed ?? []).filter((one) => ![...lower, ...live, ...vm].some((step) => step.script === one.script)) };
  const checksFile = join(REPO, 'tests', '.gate-checks.json');
  let checksKept = [...(codeRecord.checks ?? [])];
  const keep = (now: StepBook): void => writeRecord(REPO, { ...(readRecord(REPO, code) ?? codeRecord), checked: now.kept, checks: checksKept, failed: now.failed.length > 0 ? now.failed : undefined });
  keep(book);
  const booking = summarising('soak', bookingHooks(book, scopes, keep), (line) => console.log(`\n━━ ${line}`));

  let stopped: string | undefined;
  const logs = gateLogsOf(REPO, 'soak');
  const summary =(ended: string | undefined): string => `\n${summarySaid('soak', commit, summaryRows([...LOWER_STEPS, ...SOAK_STEPS], book, booking.ran(), { commit, ...(ended === undefined ? {} : { ended }), ...(stopped === undefined ? {} : { stopped }) }), minutesSince(started), [
    ...timingOf(REPO, commit, logs),
    `all each step said: ${logs}`,
    `each live and VM suite's own log and what it kept: ${join(REPO, VM_LOGS)}`,
    `the dev stack's output: ${join(REPO, DEV_STACK_LOG)}`,
  ], slowUnder(logs))}`;
  await withSummary(async () => {
    const lowerLeft = stillToRun(lower, book.kept);
    if (lowerLeft.length > 0) {
      console.log('\n━━ the merge lane\'s steps not passed on this commit, which every suite stands on');
      stopped = runSteps(REPO, commit, lowerLeft, {}, { ...booking, logs, onRunning, stopAtFirst: start.stopAtFirst, argsFor: (step: GateStep) => argsOfStep(step, scopes[step.script]) }).stopped;
    }

    const liveLeft = stillToRun(live, book.kept);
    const checksNow = checksToRun(shipChecks(), checksKept, []);
    if ('refused' in checksNow) throw new Error(checksNow.refused);
    const checksStep = liveLeft.find((step) => step.script === CHECKS_STEP);
    if (checksStep && checksNow.checks.length === 0) {
      console.log(`every mechanics check already passed on this commit: ${checksStep.name}`);
      liveLeft.splice(liveLeft.indexOf(checksStep), 1);
      booking.onPass({ name: checksStep.name, script: CHECKS_STEP, minutes: 0, at: new Date().toISOString() });
    }
    if (liveLeft.length > 0 && !stopped) {
      const stack = await freshDevStack(REPO).then(() => devStackProblem(REPO), (err: unknown) => (err instanceof Error ? err.message : String(err)));
      if (stack) {
        for (const step of liveLeft) booking.onFail({ name: step.name, script: step.script, at: new Date().toISOString(), why: [`not run: the dev stack is not there to run it against (${stack})`] });
      } else {
        console.log('\n━━ the live suites, against the dev stack, measuring what each runs');
        runSteps(REPO, commit, liveLeft, e2eEnv(), {
          logs,
          onRunning,
          envFor: (step: GateStep) => (step.script === CHECKS_STEP ? { CHECKS_LIVE_SCENARIOS: checksNow.checks.join(','), KOALA_GATE_CHECKS: checksFile } : {}),
          onEnd: (step: GateStep) => {
            if (step.script !== CHECKS_STEP || !existsSync(checksFile)) return;
            const passed = JSON.parse(readFileSync(checksFile, 'utf8')) as string[];
            rmSync(checksFile);
            checksKept = [...new Set([...checksKept, ...passed])];
            console.log(`mechanics checks passed on this commit: ${checksKept.length} of ${shipChecks().length}`);
          },
          onPass: (ran: StepPassed) => {
            if (ran.script === CHECKS_STEP && shipChecks().some((check) => !checksKept.includes(check))) return;
            booking.onPass(ran);
          },
          onFail: booking.onFail,
        });
        const folded = foldStagedIn(REPO);
        console.log(`what the live suites ran is kept for placing the next change: ${folded.runs} runs`);
      }
    }

    const vmLeft = stillToRun(vm, book.kept);
    if (vmLeft.length > 0 && !stopped) {
      console.log('\n━━ the VM suites, each building a world of its own');
      const image = await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
      await hostContainers.tag(image, 'nowrinkles/app:dev');
      console.log(`  ${image} is nowrinkles/app:dev for the VM suites`);
      const available = memoryNow().availableMB;
      const beside = await vmSuitesBeside();
      const rounds = roundsOf(roundEntriesOf(vmLeft), available, beside);
      console.log(`  ${available} MB free and disk room for ${beside} side by side: ${rounds.length} round${rounds.length === 1 ? '' : 's'}: ${roundsSaid(rounds)}`);
      await runRounds(REPO, commit, rounds, { RELEASE_LIVE_PREVIOUS: previous }, (result) => {
        if (result.passed) booking.onPass({ name: result.step.name, script: result.step.script, minutes: result.minutes, at: new Date().toISOString() });
        else booking.onFail(roundFailed(result, result.notRun === undefined && existsSync(result.log) ? readFileSync(result.log, 'utf8') : '', new Date().toISOString()));
      }, onRunning);
    }
  }, summary, console.log);

  const unsoaked = stillToRun(SOAK_STEPS, book.kept).filter((step) => !book.failed.some((failed) => failed.script === step.script));
  const owed = auditsOwed(REPO, 'soak');
  if (book.failed.length > 0 || stopped || unsoaked.length > 0 || owed) {
    if (owed) console.log(`\n${owed}`);
    if (stopped) console.log(`\n${stopped}; the live and VM suites did not run`);
    if (unsoaked.length > 0) console.log(`\nnot passed on this commit: ${unsoaked.map((step) => shortName(step.script)).join(', ')}`);
    if (commitLedger(REPO, ledgerMessage(commit, 'soak', book.failed.length > 0 ? book.failed.map((failed) => failed.script) : undefined), RUN_LOG_FILES)) console.log('the live ledger is committed on top');
    throw new Error(`${commit.slice(0, 12)} has not soaked: every failure in the summary above is fixed forward on main, each fix proven at the cheapest layer that catches it; the next soak reruns what failed and what the fixes reach`);
  }
  const steps = SOAK_STEPS.map((step) => book.kept.find((passed) => passed.script === step.script)!);
  writeRecord(REPO, { ...(readRecord(REPO, code) ?? codeRecord), checked: book.kept, checks: checksKept, soaked: { at: new Date().toISOString(), steps } });
  console.log(`\n✓ ${commit.slice(0, 12)} soaked: ${steps.length} suites in ${minutesSince(started)} min; \`npm run release\` can cut a release from it once it has shipped`);
  if (commitLedger(REPO, ledgerMessage(commit, 'soak', []), RUN_LOG_FILES)) console.log('the live ledger is committed on top');
}

inItsOwnGroup({ repo: REPO, code: () => codeCommitOf(REPO, git(REPO, ['rev-parse', 'HEAD'])) })
  .then((group) => sweptAfter('soak', REPO, () => main(group)))
  .catch((err: Error) => {
    console.error(`\n✗ soak: ${err.message}`);
    process.exit(1);
  });
