import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { checkedThrough, failuresSaid, HOTFIX, HOTFIX_STEPS, hotfixFromRecord, newestReleasable, nextVersion, pinnedSigners, releaseRefusal, SHIP_LEDGER_FILES, shippedThrough, signingKeyProblem, soakedThrough, tagMessage, VERIFY_RELEASE, type StepPassed } from './lib/gates.js';
import { buildAppImage, minutesSince } from './lib/app-image.js';
import { auditsOwed, changedNow, commitLedger, git, githubSlug, pushedGates, readIfThere, readRecord, releaseKey, runSteps, signersAt, signTag, tagSignatureProblem, updateRoot, verifyPublished, waitForRelease, writeRecord } from './lib/gate-runs.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const PUSH = !process.argv.includes('--no-push');
const HOTFIXING = process.argv.includes(HOTFIX);
const ARGS = process.argv.slice(2);
const commitAt = ARGS.indexOf('--commit');
const NAMED_COMMIT = commitAt >= 0 ? ARGS[commitAt + 1] : undefined;
const named = ARGS.find((arg, at) => !arg.startsWith('--') && ARGS[at - 1] !== '--commit');

async function main(): Promise<void> {
  const branch = git(REPO, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') throw new Error(`release runs on main, and this checkout is on ${branch}`);
  const changed = changedNow(REPO);
  if (changed.length > 0) throw new Error(`commit or set aside what is not committed first: ${changed.join(', ')}`);
  if (commitAt >= 0 && !NAMED_COMMIT) throw new Error('name the commit to release after --commit');

  const commit = git(REPO, ['rev-parse', `${NAMED_COMMIT ?? 'HEAD'}^{commit}`]);
  try { git(REPO, ['merge-base', '--is-ancestor', commit, 'main']); } catch { throw new Error(`${commit.slice(0, 12)} is not on main`); }
  const gates = pushedGates(REPO, commit);
  const record = readRecord(REPO, commit) ?? { commit };
  if (record.released) throw new Error(`${commit.slice(0, 12)} was already released as ${record.released.version}`);
  const previous = git(REPO, ['describe', '--tags', '--abbrev=0', '--match', 'v*', commit]);

  const owed = auditsOwed(REPO, 'release');
  if (owed) throw new Error(owed);
  if (!HOTFIXING) {
    const onMain = git(REPO, ['rev-list', 'main']).split('\n').filter(Boolean).map((ancestor) => ({ commit: ancestor, record: readRecord(REPO, ancestor) }));
    const refused = releaseRefusal(commit, gates, newestReleasable(onMain));
    if (refused) throw new Error(refused);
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
  const keyProblem = signingKeyProblem(key, readIfThere(`${key}.pub`), previous, signersAt(REPO, previous), pinnedSigners(git(REPO, ['show', `${commit}:${VERIFY_RELEASE}`])));
  if (keyProblem) throw new Error(keyProblem);

  console.log(HOTFIXING
    ? `hotfix ${version} from ${commit.slice(0, 12)}, after ${previous}: the image build and the typecheck only, no suites.`
    : `release ${version} from ${commit.slice(0, 12)}, after ${previous}: it shipped and soaked, so it is built, tagged and signed.`);
  const started = Date.now();
  let steps: StepPassed[];
  if (HOTFIXING) {
    await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
    if (commit === git(REPO, ['rev-parse', 'HEAD'])) {
      const ran = runSteps(REPO, commit, HOTFIX_STEPS, {});
      if (ran.failed.length > 0) throw new Error(`nothing is tagged:\n${failuresSaid(ran.failed, 'this commit is released')}`);
      steps = ran.passed;
    } else {
      const fromRecord = hotfixFromRecord(checkedThrough(gates));
      if ('refused' in fromRecord) throw new Error(`nothing is tagged: ${commit.slice(0, 12)} ${fromRecord.refused}`);
      console.log(`  the typecheck passed on ${commit.slice(0, 12)} at ${fromRecord.steps[0]!.at ?? 'an unrecorded time'}, in its own record; the checkout is main's head, so nothing runs against it`);
      steps = fromRecord.steps;
    }
  } else {
    await buildAppImage(REPO, commit, (line) => console.log(`  ${line}`));
    steps = soakedThrough(gates)!.steps;
  }
  writeRecord(REPO, { ...(readRecord(REPO, commit) ?? record), shipped, released: { at: new Date().toISOString(), steps, version, previous, ...(HOTFIXING ? { hotfix: true as const } : {}) } });
  console.log(`\nsigning ${version} with ${key}`);
  signTag(REPO, version, commit, tagMessage(version, commit, previous, steps, HOTFIXING), key);
  const unsigned = tagSignatureProblem(REPO, version);
  if (unsigned) throw new Error(`${version} was tagged but does not verify: ${unsigned}`);
  console.log(`✓ ${version} ${HOTFIXING ? 'tagged as a hotfix' : 'released'}: ${steps.length} steps in ${minutesSince(started)} min, tagged and signed`);

  const ledger = HOTFIXING ? false : commitLedger(REPO, `The live ledger records ${version} passing release`, SHIP_LEDGER_FILES);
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
