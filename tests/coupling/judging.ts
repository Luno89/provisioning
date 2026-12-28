import { FAILURES_FILE, ledgerCheckout } from '../lib/audits.js';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { judge, learnedWeights, type Codebase, type Judgement, type Learned, type Run, type Score, type Weights } from '@koala/coupling';
import { HASHED_PATHS, proofStore } from './artifacts.js';
import { fileHashes, historyOf, linesNowIn } from './impact.js';
import { keepProofs, proofsIn, runsEnded, runsNeverEnded, stagedFolders, type NeverEnded, type Running } from './proof-store.js';
import { chosenProofs, foldRuns, runsFromProofs, type StagedRun } from './proofs.js';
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

export interface Evidence {
  runs: Run[];
  churn: Record<string, number>;
  failures: Record<string, number>;
  unchecked: Record<string, Unchecked>;
  scores: Record<string, Score>;
  versions: Record<string, string>;
  faults: KnownFault[];
  mutationRuns: KeptRun[];
}

export const NO_EVIDENCE: Evidence = { runs: [], churn: {}, failures: {}, unchecked: {}, scores: {}, versions: {}, faults: [], mutationRuns: [] };

export function judgeWith(graph: Graph, evidence: Evidence, asked: Changed): Judging {
  const dependencyCalls = graph.edges.filter((edge) => edge.through === 'dependency');
  const modules = new Set(dependencyCalls.flatMap((edge) => edge.path?.slice(0, 1) ?? []));
  const codebase: Codebase = { ...codebaseOf(graph, evidence.runs, {
    ...('lines' in asked ? asked.lines : { changed: [] }),
    versions: Object.fromEntries(Object.entries(evidence.versions).filter(([module]) => modules.has(module))),
    churn: evidence.churn,
    failures: evidence.failures,
  }), unchecked: evidence.unchecked, scores: evidence.scores };
  if ('units' in asked) codebase.changed = [...asked.units].sort();
  const faultsByFile: Record<string, number> = {};
  for (const fault of evidence.faults) faultsByFile[fault.file] = (faultsByFile[fault.file] ?? 0) + 1;
  codebase.history = { ...codebase.history, faults: faultsByFile };
  const faultsFound = backtest(judge(codebase, STARTING, SHARED), evidence.faults);
  const learned = learnedWeights(STARTING, [...evidenceFrom(evidence.mutationRuns, Date.now()), ...faultEvidence(faultsFound)], { strength: 10, halfLife: 30 });
  const judged = judge(codebase, learned.weights, SHARED);
  return { graph, dependencyCalls, codebase, judged, weights: learned.weights, learned, mutationRuns: evidence.mutationRuns.length, tested: backtest(judged, evidence.faults) };
}

export const judgingGraph = (root: string): Graph => builtGraph(root, WORKSPACES, { withinFiles: true }).graph;

export function judgeRepo(root: string, changed: () => Changed, say: (line: string) => void, graph: Graph = judgingGraph(root)): Judging {
  return judgeWith(graph, evidenceIn(root, graph, say), changed());
}

export interface Folded { runs: number; ended: number; unfinished: string[]; going: string[]; neverEnded: NeverEnded[] }

export function foldStaged(staged: string, store: string, graph: Graph, now: Readonly<Record<string, string>>, running?: Running): Folded {
  const { ended, going, neverEnded } = stagedFolders(staged, running);
  const folded: Folded = { runs: 0, ended: 0, unfinished: [], going, neverEnded };
  const fold = (folder: string, runs: StagedRun[]): void => {
    keepProofs(store, foldRuns(graph, runs, now), staged);
    rmSync(folder, { recursive: true, force: true });
    folded.runs += runs.length;
    folded.unfinished.push(...runs.filter((run) => run.unfinished).map((run) => run.test));
  };
  for (const folder of ended) {
    fold(folder, runsEnded(staged, folder));
    folded.ended += 1;
  }
  for (const { folder } of neverEnded) fold(folder, runsNeverEnded(staged, folder));
  return folded;
}

const NOT_PROOF = 'so what it ran is kept as not passed, never as proof';

export const foldedSaid = (folded: Folded): string[] => [
  ...(folded.going.length > 0 ? [`${folded.going.length} runs still going, judged once they end: ${folded.going.join(', ')}`] : []),
  ...folded.neverEnded.map(({ folder, pid }) => (pid === undefined
    ? `${folder} never ended: it names no process, as only runs staged before runs named theirs do, ${NOT_PROOF}`
    : `${folder} never ended: its process ${pid} is gone, ${NOT_PROOF}`)),
  ...(folded.unfinished.length > 0 ? [`${folded.unfinished.length} test files their run never said passed or failed (the run was stopped), kept as not passed: ${folded.unfinished.join(', ')}`] : []),
];

export const liveProofSaid = (runs: readonly Run[], store: string): string[] => (runs.some((run) => run.layer === 'vm')
  ? []
  : [`no live suite has kept a proof in ${store}, so code only the live suites run counts as no test running it until the soak runs them measured (COUPLING_LIVE=1)`]);

export const foldStagedIn = (root: string, graph: Graph = judgingGraph(root), now: Readonly<Record<string, string>> = fileHashes(root, HASHED_PATHS)): Folded =>
  foldStaged(STAGED, proofStore(root), graph, now);

export function evidenceIn(root: string, graph: Graph, say: (line: string) => void): Evidence {
  const git = (args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  const evidence = join(root, 'tests', 'coupling', 'evidence.json');
  const mutationRuns = existsSync(evidence) ? JSON.parse(readFileSync(evidence, 'utf8')) as KeptRun[] : [];

  const now = fileHashes(root, HASHED_PATHS);
  const store = proofStore(root);
  const folded = foldStagedIn(root, graph, now);
  foldedSaid(folded).forEach(say);
  const kept = proofsIn(store);
  if (kept.length === 0) throw new Error(`no proofs kept in ${store}: every vitest run through the tiers keeps what its tests prove, so run the tests the change affects (npm run coverage:gaps) or the tiers`);
  const history = historyOf(root, HASHED_PATHS);
  const { runs, failed }: { runs: Run[]; failed: string[] } = runsFromProofs(chosenProofs(kept, now, history.inHistory, history.everHeld), graph, now, linesNowIn(root));
  say(`judged from ${runs.length + failed.length} test files' kept proofs, ${folded.runs} of them new from ${folded.ended} runs`);
  if (failed.length > 0) say(`${failed.length} test files failed their last run of this code, so their edges are unproven: ${failed.join(', ')}`);
  liveProofSaid(runs, store).forEach(say);

  const churn: Record<string, number> = {};
  for (const file of git(['log', `--since=${CHURN_SINCE}`, '--name-only', '--format=']).split('\n').filter(Boolean)) churn[file] = (churn[file] ?? 0) + 1;
  const failedAt = JSON.parse(readFileSync(join(ledgerCheckout(root), FAILURES_FILE), 'utf8')) as Record<string, string[]>;
  const failures = Object.fromEntries(Object.entries(failedAt).map(([test, times]) => [test, times.length]));

  const unchecked: Record<string, Unchecked> = {};
  const scores: Record<string, Score> = {};
  for (const { workspace, report } of Object.values(AREAS)) {
    const at = join(root, report);
    if (!existsSync(at)) continue;
    const run = JSON.parse(readFileSync(at, 'utf8')) as MutationReport;
    Object.assign(unchecked, survivorsIn(run, workspace, Object.values(graph.units)));
    Object.assign(scores, scoresIn(run, workspace, Object.values(graph.units)));
  }
  return {
    runs,
    churn,
    failures,
    unchecked,
    scores,
    versions: versionsOf(readFileSync(join(root, 'package-lock.json'), 'utf8'), readFileSync(join(root, 'dependencies.pins.json'), 'utf8')),
    faults: JSON.parse(readFileSync(join(root, 'tests', 'coupling', 'faults.json'), 'utf8')) as KnownFault[],
    mutationRuns,
  };
}
