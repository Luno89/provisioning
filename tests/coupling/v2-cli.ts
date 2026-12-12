import { FAILURES_FILE, ledgerCheckout } from '../lib/audits.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldTo, judge, learnedWeights, reportOf, untestedList, type UntestedList, type Weights } from '@koala/coupling';
import { DECISIONS } from '../alignment/decisions.js';
import { grants } from '../lib/baseline-growth.js';
import { acceptedUntested } from './accepted.js';
import { HASHED_PATHS, proofStore, ROOT } from './artifacts.js';
import { fileHashes } from './impact.js';
import { keepProofs, proofsIn, stagedIn } from './proof-store.js';
import { chosenProofs, foldRuns, runsFromProofs } from './proofs.js';
import { STAGED } from './staged.js';
import { builtGraph } from './repo-graph.js';
import { WORKSPACES } from './workspaces.js';
import { changedBase, changedLinesIn, codebaseOf, isService, JUDGED_FROM, SHARING, versionsIn } from './v2.js';
import { AREAS, evidenceFrom, scoresIn, survivorsIn, type KeptRun, type MutationReport, type Unchecked } from './mutation.js';
import { backtest, faultEvidence, type KnownFault } from './faults.js';

const STARTING: Weights = { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 };
const EVIDENCE = join(ROOT, 'tests', 'coupling', 'evidence.json');
const mutationRuns = existsSync(EVIDENCE) ? JSON.parse(readFileSync(EVIDENCE, 'utf8')) as KeptRun[] : [];
const CHURN_SINCE = '90 days ago';

const git = (args: readonly string[]): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
const lines = (text: string): string[] => text.split('\n').filter(Boolean);
const untracked = lines(git(['ls-files', '--others', '--exclude-standard']));
const shipped = git(['merge-base', 'HEAD', 'origin/main']).trim();
const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', JUDGED_FROM, shipped], { cwd: ROOT, encoding: 'utf8' });
if (ancestry.status !== 0 && ancestry.status !== 1) throw new Error(`git could not say whether ${JUDGED_FROM} is shipped: ${ancestry.stderr.trim()}`);
const startShipped = ancestry.status === 0;

const graph = builtGraph(ROOT, WORKSPACES, { withinFiles: true }).graph;
const dependencyCalls = graph.edges.filter((edge) => edge.through === 'dependency');
const modules = [...new Set(dependencyCalls.flatMap((edge) => edge.path?.slice(0, 1) ?? []))].sort();

const now = fileHashes(ROOT, HASHED_PATHS);
const staging = stagedIn(STAGED);
const store = proofStore(ROOT);
keepProofs(store, foldRuns(graph, staging.runs, now));
for (const folder of staging.ended) rmSync(folder, { recursive: true, force: true });
const unfinished = staging.runs.filter((run) => run.unfinished).map((run) => run.test);
if (staging.going.length > 0) console.log(`${staging.going.length} runs still going, judged once they end: ${staging.going.join(', ')}`);
if (unfinished.length > 0) console.log(`${unfinished.length} test files their run never said passed or failed (the run was stopped), kept as not passed: ${unfinished.join(', ')}`);
const kept = proofsIn(store);
if (kept.length === 0) throw new Error(`no proofs kept in ${store}: every vitest run through the tiers keeps what its tests prove, so run the tests the change affects (npm run coverage:gaps) or the tiers`);
const { runs, failed } = runsFromProofs(chosenProofs(kept, now), graph, now);
console.log(`judged from ${runs.length + failed.length} test files' kept proofs, ${staging.runs.length} of them new from ${staging.ended.length} runs`);
if (failed.length > 0) console.log(`${failed.length} test files failed their last run of this code, so their edges are unproven: ${failed.join(', ')}`);

const churn: Record<string, number> = {};
for (const file of lines(git(['log', `--since=${CHURN_SINCE}`, '--name-only', '--format=']))) churn[file] = (churn[file] ?? 0) + 1;
const failedAt = JSON.parse(readFileSync(join(ledgerCheckout(ROOT), FAILURES_FILE), 'utf8')) as Record<string, string[]>;
const failures = Object.fromEntries(Object.entries(failedAt).map(([test, times]) => [test, times.length]));

const unchecked: Record<string, Unchecked> = {};
const scores: Record<string, { caught: number; missed: number }> = {};
for (const { workspace, report } of Object.values(AREAS)) {
  const at = join(ROOT, report);
  if (!existsSync(at)) continue;
  const run = JSON.parse(readFileSync(at, 'utf8')) as MutationReport;
  Object.assign(unchecked, survivorsIn(run, workspace, Object.values(graph.units)));
  Object.assign(scores, scoresIn(run, workspace, Object.values(graph.units)));
}
const changedNow = changedLinesIn(git(['diff', '-U0', '--no-color', '--no-ext-diff', changedBase({ shipped, startShipped })]));
const codebase = { ...codebaseOf(graph, runs, {
  changed: [...new Set([...changedNow.whole, ...untracked])],
  changedLines: changedNow.lines,
  removedAfter: changedNow.removedAfter,
  versions: versionsIn(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'), modules),
  churn,
  failures,
}), unchecked, scores };
const SHARED = { dependency: SHARING, composition: { target: 0.5 } };
const FAULTS = JSON.parse(readFileSync(join(ROOT, 'tests', 'coupling', 'faults.json'), 'utf8')) as KnownFault[];
const faultsByFile: Record<string, number> = {};
for (const fault of FAULTS) faultsByFile[fault.file] = (faultsByFile[fault.file] ?? 0) + 1;
codebase.history = { ...codebase.history, faults: faultsByFile };
const faultsFound = backtest(judge(codebase, STARTING, SHARED), FAULTS);
const learned = learnedWeights(STARTING, [...evidenceFrom(mutationRuns, Date.now()), ...faultEvidence(faultsFound)], { strength: 10, halfLife: 30 });
const WEIGHTS = learned.weights;
const judged = judge(codebase, WEIGHTS, SHARED);
const tested = backtest(judged, FAULTS);
const args = process.argv.slice(2);
const shown = Number(args.find((arg) => /^\d+$/.test(arg)) ?? 25);
console.log(`layer weights, from ${mutationRuns.length} mutation runs: ${Object.entries(WEIGHTS).map(([layer, weight]) => `${layer} ${weight.toFixed(2)} (${learned.evidence[layer as keyof Weights].caught} caught, ${learned.evidence[layer as keyof Weights].missed} missed)`).join(', ')}`);
const failureLinks = judged.links.filter((link) => link.id.endsWith('!fails'));
for (const [what, service] of [['a service', true], ['an in-process library', false]] as const) {
  const calls = dependencyCalls.filter((edge) => isService(edge.path?.[0] ?? '') === service);
  const handled = failureLinks.filter((link) => isService(link.path?.[0]?.replace(/!fails$/, '') ?? '') === service);
  console.log(`dependency failures: ${calls.length} calls into ${what}, ${handled.length} handle their failure where they are made, ${handled.filter((link) => link.provenAt.length > 0).length} of those proven by a run that entered the handler at a layer where it is real`);
}
console.log(reportOf(judged, shown));
console.log(`known faults, against the risk given their code: ${tested.inRiskierHalf} of ${tested.judged} in the riskier half`);
for (const entry of tested.faults) console.log(entry.found ? `  ${String(entry.percentile).padStart(3)}%  ${entry.fault.file}#${entry.fault.name} (rank ${entry.rank} of ${entry.ofAll}, run at ${entry.runAt.join(', ') || 'no layer'}): ${entry.fault.what}` : `    -   ${entry.fault.file}#${entry.fault.name}: not in the graph`);
if (judged.blocking.length > 0) process.exitCode = 1;

const LIST = join(ROOT, 'tests', 'coupling', 'untested.json');
const writeList = (list: UntestedList) => writeFileSync(LIST, `${JSON.stringify(list, null, 1)}\n`);
if (!existsSync(LIST)) {
  if (!args.includes('--seed')) throw new Error(`${LIST} does not exist: run once with --seed to record today's untested functions`);
  writeList(untestedList(judged.untested));
  console.log(`untested list written: ${judged.untested.length} functions`);
} else {
  if (args.includes('--seed')) throw new Error(`${LIST} exists: the untested list only shrinks, so it is never seeded again; use --prune`);
  const list = JSON.parse(readFileSync(LIST, 'utf8')) as UntestedList;
  if (args.includes('--accept')) {
    const accepted = acceptedUntested(list, untestedList(judged.untested), grants(DECISIONS));
    if ('refused' in accepted) throw new Error(accepted.refused);
    writeList(accepted.list);
    console.log(`untested list taken as it is today, as the register allows: ${Object.keys(accepted.list).length} functions`);
    process.exit(0);
  }
  const held = heldTo(judged.untested, list);
  for (const key of held.added) console.log(`new untested function: ${key}`);
  for (const fixed of held.fixed) console.log(`now tested or gone, prune it: ${fixed.key} (${fixed.was} -> ${fixed.now})`);
  if (args.includes('--prune') && held.added.length === 0) writeList(Object.fromEntries(Object.entries(list).flatMap(([key, was]) => { const now = held.fixed.find((fixed) => fixed.key === key)?.now ?? was; return now > 0 ? [[key, now]] : []; })));
  else if (held.added.length > 0 || held.fixed.length > 0) process.exitCode = 1;
}
