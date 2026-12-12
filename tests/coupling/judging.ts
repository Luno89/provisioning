import { FAILURES_FILE, ledgerCheckout } from '../lib/audits.js';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { judge, learnedWeights, type Codebase, type Judgement, type Learned, type Run, type Weights } from '@koala/coupling';
import { HASHED_PATHS, proofStore } from './artifacts.js';
import { fileHashes } from './impact.js';
import { keepProofs, proofsIn, stagedIn } from './proof-store.js';
import { chosenProofs, foldRuns, runsFromProofs } from './proofs.js';
import { STAGED } from './staged.js';
import { builtGraph } from './repo-graph.js';
import { WORKSPACES } from './workspaces.js';
import { codebaseOf, SHARING, type Context } from './v2.js';
import type { Edge, Graph } from './graph.js';
import { versionsOf } from './versions.js';
import { AREAS, evidenceFrom, scoresIn, survivorsIn, type KeptRun, type MutationReport, type Unchecked } from './mutation.js';
import { backtest, faultEvidence, type KnownFault } from './faults.js';

const STARTING: Weights = { unit: 0.5, component: 0.6, contract: 0.7, container: 0.8, vm: 0.9 };
const CHURN_SINCE = '90 days ago';
export const SHARED = { dependency: SHARING, composition: { target: 0.5 } };

export type Changed = { lines: Pick<Context, 'changed' | 'changedLines' | 'removedAfter'> } | { units: string[] };

export interface Judging {
  graph: Graph;
  dependencyCalls: Edge[];
  codebase: Codebase;
  judged: Judgement;
  weights: Weights;
  learned: Learned;
  mutationRuns: number;
  tested: ReturnType<typeof backtest>;
}

export function judgeRepo(root: string, changed: () => Changed, say: (line: string) => void): Judging {
  const git = (args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  const evidence = join(root, 'tests', 'coupling', 'evidence.json');
  const mutationRuns = existsSync(evidence) ? JSON.parse(readFileSync(evidence, 'utf8')) as KeptRun[] : [];
  const graph = builtGraph(root, WORKSPACES, { withinFiles: true }).graph;
  const dependencyCalls = graph.edges.filter((edge) => edge.through === 'dependency');
  const modules = [...new Set(dependencyCalls.flatMap((edge) => edge.path?.slice(0, 1) ?? []))].sort();

  const now = fileHashes(root, HASHED_PATHS);
  const staging = stagedIn(STAGED);
  const store = proofStore(root);
  keepProofs(store, foldRuns(graph, staging.runs, now));
  for (const folder of staging.ended) rmSync(folder, { recursive: true, force: true });
  const unfinished = staging.runs.filter((run) => run.unfinished).map((run) => run.test);
  if (staging.going.length > 0) say(`${staging.going.length} runs still going, judged once they end: ${staging.going.join(', ')}`);
  if (unfinished.length > 0) say(`${unfinished.length} test files their run never said passed or failed (the run was stopped), kept as not passed: ${unfinished.join(', ')}`);
  const kept = proofsIn(store);
  if (kept.length === 0) throw new Error(`no proofs kept in ${store}: every vitest run through the tiers keeps what its tests prove, so run the tests the change affects (npm run coverage:gaps) or the tiers`);
  const { runs, failed }: { runs: Run[]; failed: string[] } = runsFromProofs(chosenProofs(kept, now), graph, now);
  say(`judged from ${runs.length + failed.length} test files' kept proofs, ${staging.runs.length} of them new from ${staging.ended.length} runs`);
  if (failed.length > 0) say(`${failed.length} test files failed their last run of this code, so their edges are unproven: ${failed.join(', ')}`);

  const churn: Record<string, number> = {};
  for (const file of git(['log', `--since=${CHURN_SINCE}`, '--name-only', '--format=']).split('\n').filter(Boolean)) churn[file] = (churn[file] ?? 0) + 1;
  const failedAt = JSON.parse(readFileSync(join(ledgerCheckout(root), FAILURES_FILE), 'utf8')) as Record<string, string[]>;
  const failures = Object.fromEntries(Object.entries(failedAt).map(([test, times]) => [test, times.length]));

  const unchecked: Record<string, Unchecked> = {};
  const scores: Record<string, { caught: number; missed: number }> = {};
  for (const { workspace, report } of Object.values(AREAS)) {
    const at = join(root, report);
    if (!existsSync(at)) continue;
    const run = JSON.parse(readFileSync(at, 'utf8')) as MutationReport;
    Object.assign(unchecked, survivorsIn(run, workspace, Object.values(graph.units)));
    Object.assign(scores, scoresIn(run, workspace, Object.values(graph.units)));
  }
  const asked = changed();
  const codebase: Codebase = { ...codebaseOf(graph, runs, {
    ...('lines' in asked ? asked.lines : { changed: [] }),
    versions: Object.fromEntries(Object.entries(versionsOf(readFileSync(join(root, 'package-lock.json'), 'utf8'), readFileSync(join(root, 'dependencies.pins.json'), 'utf8'))).filter(([module]) => modules.includes(module))),
    churn,
    failures,
  }), unchecked, scores };
  if ('units' in asked) codebase.changed = [...asked.units].sort();
  const faults = JSON.parse(readFileSync(join(root, 'tests', 'coupling', 'faults.json'), 'utf8')) as KnownFault[];
  const faultsByFile: Record<string, number> = {};
  for (const fault of faults) faultsByFile[fault.file] = (faultsByFile[fault.file] ?? 0) + 1;
  codebase.history = { ...codebase.history, faults: faultsByFile };
  const faultsFound = backtest(judge(codebase, STARTING, SHARED), faults);
  const learned = learnedWeights(STARTING, [...evidenceFrom(mutationRuns, Date.now()), ...faultEvidence(faultsFound)], { strength: 10, halfLife: 30 });
  const judged = judge(codebase, learned.weights, SHARED);
  return { graph, dependencyCalls, codebase, judged, weights: learned.weights, learned, mutationRuns: mutationRuns.length, tested: backtest(judged, faults) };
}
