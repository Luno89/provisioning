import { execFileSync, spawnSync } from 'node:child_process';
import { hostContainers } from './lib/dead-states.js';
import { resolve } from 'node:path';
import { argsOfStep, bookingHooks, checkedThrough, failuresSaid, HOTFIX, HOTFIX_STEPS, nextVersion, passedUnchanged, RELEASE_STEPS, releaseRun, roundEntriesOf, roundsOf, roundsSaid, scopeSaid, shippedThrough, shortName, signingKeyProblem, stillToRun, tagMessage, type StepBook, type StepFailed, type StepPassed } from './lib/gates.js';
import { planSince, releasePlanSince, tierPlannerOf } from './lib/gate-since.js';
import { availableMemoryMB } from './lib/vm-rounds.js';
import { buildAppImage, minutesSince } from './lib/app-image.js';
import { changedNow, commitLedger, git, githubSlug, reportSlower, pushedGates, readIfThere, readRecord, releaseKey, runRounds, runSteps, signersAt, signTag, tagSignatureProblem, updateRoot, verifyPublished, waitForRelease, writeRecord } from './lib/gate-runs.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const PUSH = !process.argv.includes('--no-push');
const HOTFIXING = process.argv.includes(HOTFIX);
const CHECKING = process.argv.includes('--check');
const named = process.argv.slice(2).find((arg) => !arg.startsWith('--'));

async function main(): Promise<void> {
  const branch = git(REPO, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') throw new Error(`release runs on main, and this checkout is on ${branch}`);
  const changed = changedNow(REPO);
  if (changed.length > 0) throw new Error(`commit or set aside what is not committed first: ${changed.join(', ')}`);

  const commit = git(REPO, ['rev-parse', 'HEAD']);
  const gates = pushedGates(REPO, commit);
  const record = readRecord(REPO, commit) ?? { commit };
  if (record.released) throw new Error(`${commit.slice(0, 12)} was already released as ${record.released.version}`);
  const previous = git(REPO, ['describe', '--tags', '--abbrev=0', '--match', 'v*', commit]);
  const env = {
    RELEASE_LIVE_PREVIOUS: previous,
  };

  const runChecks = async (): Promise<{ checked: StepPassed[]; failed: StepFailed[] }> => {
    const passedOnCommit = checkedThrough(gates);
    const { lower, vm } = releaseRun(passedOnCommit);
    const scopes = { ...(lower.length > 0 ? planSince(REPO, commit, lower, tierPlannerOf(REPO, commit)) : {}), ...releasePlanSince(REPO, commit) };
    console.log('  what each step runs, the layers below the VM suites first, from the nearest commit it passed on; a failure is never carried');
    for (const step of [...lower, ...vm]) console.log(`    ${shortName(step.script)}: ${scopeSaid(scopes[step.script]!)}`);
    const unchanged = passedUnchanged([...lower, ...vm], scopes, passedOnCommit, new Date().toISOString());
    if (passedOnCommit.length) console.log(`  already passed for ${commit.slice(0, 12)}: ${passedOnCommit.map((step) => shortName(step.script)).join(', ')}`);
    const book: StepBook = { kept: [...passedOnCommit, ...unchanged], failed: (record.failed ?? []).filter((one) => ![...lower, ...vm].some((step) => step.script === one.script)) };
    const keep = (now: StepBook): void => writeRecord(REPO, { ...(readRecord(REPO, commit) ?? record), checked: now.kept, failed: now.failed.length > 0 ? now.failed : undefined });
    keep(book);
    const booking = bookingHooks(book, scopes, keep);
    const lowerLeft = stillToRun(lower, book.kept);
    if (lowerLeft.length > 0) {
      console.log('\n━━ the layers below the VM suites, the steps ship runs before its live suites');
      const ran = runSteps(REPO, commit, lowerLeft, {}, { ...booking, argsFor: (step) => argsOfStep(step, scopes[step.script]) });
      if (ran.stopped) {
        console.log(`\n${ran.stopped}; the VM suites did not run`);
        return { checked: book.kept, failed: book.failed };
      }
    }
    const left = stillToRun(vm, book.kept);
    if (left.length === 0) return { checked: book.kept, failed: book.failed };
    const image = await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
    await hostContainers.tag(image, 'nowrinkles/app:dev');
    console.log(`  ${image} is nowrinkles/app:dev for the VM suites`);
    const available = availableMemoryMB();
    const rounds = roundsOf(roundEntriesOf(left), available);
    console.log(`  ${available} MB free: ${rounds.length} round${rounds.length === 1 ? '' : 's'}: ${roundsSaid(rounds)}`);
    const results = await runRounds(REPO, commit, rounds, env);
    for (const result of results) {
      if (result.passed) booking.onPass({ name: result.step.name, script: result.step.script, minutes: result.minutes, at: new Date().toISOString() });
      else booking.onFail({ name: result.step.name, script: result.step.script, at: new Date().toISOString(), why: [result.notRun === undefined ? `failed; its run is kept in ${result.log}` : `not run: ${result.notRun}`] });
    }
    console.log('\n| Step | Result | Minutes |\n|---|---|---|');
    for (const step of RELEASE_STEPS) {
      const result = results.find((one) => one.step.script === step.script);
      const kept = unchanged.find((one) => one.script === step.script)?.scope;
      console.log(`| ${step.name} | ${result ? (result.passed ? 'passed' : result.notRun === undefined ? 'failed' : `not run: ${result.notRun}`) : kept ? scopeSaid(kept) : 'passed before'} | ${result?.minutes ?? '—'} |`);
    }
    reportSlower(REPO, commit);
    return { checked: book.kept, failed: book.failed };
  };

  if (CHECKING) {
    console.log(`check ${commit.slice(0, 12)}: the layers below the VM suites, then every release step in rounds by free memory, carrying on past a failure; nothing is tagged.`);
    const started = Date.now();
    const { failed } = await runChecks();
    if (failed.length) throw new Error(`${commit.slice(0, 12)} does not release:\n${failuresSaid(failed)}`);
    console.log(`\n✓ every release step passed for ${commit.slice(0, 12)} in ${minutesSince(started)} min; \`npm run release\` on it (or a ledger commit on top) goes straight to signing`);
    return;
  }

  const shipped = shippedThrough(gates);
  if (!shipped) throw new Error(`${commit.slice(0, 12)} has not shipped; run \`npm run ship\` first`);
  git(REPO, ['fetch', '-q', 'origin', 'main']);
  try { git(REPO, ['merge-base', '--is-ancestor', commit, 'origin/main']); } catch { throw new Error(`origin/main does not have ${commit.slice(0, 12)}; run \`npm run ship\` to push it`); }

  const tags = git(REPO, ['tag', '--list', 'v*']).split('\n').filter(Boolean);
  const version = named ?? nextVersion(new Date().toISOString(), tags);
  if (tags.includes(version)) throw new Error(`${version} already exists`);
  if (!/^v\d{4}\.\d{2}\.\d{2}(-\d+)?$/.test(version)) throw new Error(`${version} is not v<year>.<month>.<day>[-<n>]`);

  const key = releaseKey();
  const keyProblem = signingKeyProblem(key, readIfThere(`${key}.pub`), previous, signersAt(REPO, previous));
  if (keyProblem) throw new Error(keyProblem);

  console.log(HOTFIXING
    ? `hotfix ${version} from ${commit.slice(0, 12)}, after ${previous}: the image build and the typecheck only, no suites.`
    : `release ${version} from ${commit.slice(0, 12)}, after ${previous}: every release step not yet passed for this commit, in rounds by free memory. Leave this checkout as it is until it ends; work elsewhere.`);
  const started = Date.now();
  let steps: StepPassed[];
  if (HOTFIXING) {
    await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
    const ran = runSteps(REPO, commit, HOTFIX_STEPS, {});
    if (ran.failed.length > 0) throw new Error(`nothing is tagged:\n${failuresSaid(ran.failed)}`);
    steps = ran.passed;
  } else {
    const { checked, failed } = await runChecks();
    if (failed.length) throw new Error(`nothing is tagged; the steps that passed are kept for this commit, and the next run reruns what failed and what the fixes reach:\n${failuresSaid(failed)}`);
    await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
    steps = RELEASE_STEPS.map((step) => checked.find((passed) => passed.script === step.script)!);
  }
  writeRecord(REPO, { ...(readRecord(REPO, commit) ?? record), shipped, released: { at: new Date().toISOString(), steps, version, previous, ...(HOTFIXING ? { hotfix: true as const } : {}) } });
  console.log(`\nsigning ${version} with ${key}`);
  signTag(REPO, version, commit, tagMessage(version, commit, previous, steps, HOTFIXING), key);
  const unsigned = tagSignatureProblem(REPO, version);
  if (unsigned) throw new Error(`${version} was tagged but does not verify: ${unsigned}`);
  console.log(`✓ ${version} ${HOTFIXING ? 'tagged as a hotfix' : 'released'}: ${steps.length} steps in ${minutesSince(started)} min, tagged and signed`);

  const ledger = HOTFIXING ? false : commitLedger(REPO, `The live ledger records ${version} passing release`);
  if (!PUSH) {
    console.log(`not pushed (--no-push); push with: git push origin ${ledger ? 'main ' : ''}${version}`);
    return;
  }
  const pushed = spawnSync('git', ['push', 'origin', ...(ledger ? ['main'] : []), version], { cwd: REPO, stdio: 'inherit' });
  if (pushed.status !== 0) throw new Error('git push failed');
  console.log(`GitHub builds, attests and publishes the image and chart for ${version} now (the Release workflow); waiting for it`);
  waitForRelease(githubSlug(REPO), version, (line) => console.log(`  ${line}`));
  const digest = verifyPublished(REPO, version, commit);
  console.log(`✓ ${digest} is attested as built by release.yml from ${commit.slice(0, 12)} at ${version}, the check root makes before it moves`);

  const root = process.env.ROOT_SSH;
  if (!root) {
    console.log('root moves onto it at its next hourly look (set ROOT_SSH=<user@host> to move it now)');
    return;
  }
  console.log(`updating root (${root})`);
  if (!updateRoot(root, version, process.env.ROOT_REPO_DIR ?? '/opt/nowrinkles')) throw new Error(`root did not move onto ${version}; it tries again at its next hourly look, or run scripts/root-node/release-watch.sh ${version} there`);
  console.log(`root runs ${version}; instances on automatic updates follow at their next check-in`);
}

main().catch((err: Error) => {
  console.error(`\n✗ release: ${err.message}`);
  process.exit(1);
});
