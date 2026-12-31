import { FAILURES_FILE, ledgerCheckout } from '../lib/audits.js';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { judge, learnedWeights, type Blocked, type Codebase, type CodeUnit, type Judgement, type Layer, type Learned, type Run, type Score, type Weights } from '@koala/coupling';
import { HASHED_PATHS, proofStore } from './artifacts.js';
import { fileHashes, historyOf, linesNowIn, type Change, type TreeHistory } from './impact.js';
import { eachProof, keepProofs, runsEnded, runsNeverEnded, stagedFolders, type NeverEnded, type Running } from './proof-store.js';
import { choosingProofs, foldRuns, runsFromProofs, type FromProofs, type KeptProof, type LinesNow, type StagedRun } from './proofs.js';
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

export interface ToRun { test: string; layer: Layer }

export interface Refusals { judged: number; blocking: Blocked[]; certain: Blocked[] }

export function refusalsWith(graph: Graph, evidence: Evidence, asked: Changed, toRun: (unit: CodeUnit) => readonly ToRun[]): Refusals {
  const { judged, codebase } = judgeWith(graph, evidence, asked);
  const { blocking } = judged;
  const atBest = blocking.flatMap((unit) => toRun(unit).map(({ test, layer }): Run => ({ test, layer, units: [unit.id], links: [] })));
  if (atBest.length === 0) return { judged: codebase.changed.length, blocking, certain: blocking };
  const still = new Set(judgeWith(graph, { ...evidence, runs: [...evidence.runs, ...atBest] }, asked).judged.blocking.map((unit) => unit.id));
  return { judged: codebase.changed.length, blocking, certain: blocking.filter((unit) => still.has(unit.id)) };
}

export const changedIn = (change: Change): Changed => ({ lines: { changed: change.whole, changedLines: change.lines, removedAfter: change.removedAfter } });

export const judgingGraph =(root: string): Graph => builtGraph(root, WORKSPACES, { withinFiles: true }).graph;

export function judgeRepo(root: string, changed: () => Changed, say: (line: string) => void, graph: Graph = judgingGraph(root)): Judging {
  return judgeWith(graph, evidenceIn(root, graph, say), changed());
}

export interface Folded { runs: number; ended: number; unfinished: string[]; going: string[]; neverEnded: NeverEnded[]; proofs: KeptProof[] }

export function foldStaged(staged: string, store: string, graph: Graph, now: Readonly<Record<string, string>>, running?: Running): Folded {
  const { ended, going, neverEnded } = stagedFolders(staged, running);
  const folded: Folded = { runs: 0, ended: 0, unfinished: [], going, neverEnded, proofs: [] };
  const fold = (folder: string, runs: StagedRun[]): void => {
    const proofs = foldRuns(graph, runs, now);
    keepProofs(store, proofs, staged);
    rmSync(folder, { recursive: true, force: true });
    for (const proof of proofs) folded.proofs.push(proof);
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

export const foldedSaid = (folded: Omit<Folded, 'proofs'>): string[] => [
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

export interface KeptAt { staged: string; store: string; graph: Graph; now: Readonly<Record<string, string>>; history: TreeHistory; linesNow: LinesNow; running?: Running }

export interface KeptProofs {
  folded: Folded;
  read: () => Generator<KeptProof, void>;
  foldNew: () => Folded;
  runs: () => FromProofs;
  layerOf: (test: string) => Layer | undefined;
}

export function keptProofs({ staged, store, graph, now, history, linesNow, running }: KeptAt): KeptProofs {
  const choosing = choosingProofs(now, history.inHistory, history.everHeld);
  const fold = (): Folded => foldStaged(staged, store, graph, now, running);
  return {
    folded: fold(),
    *read() {
      for (const proof of eachProof(store)) {
        choosing.add(proof);
        yield proof;
      }
    },
    foldNew: () => {
      const folded = fold();
      folded.proofs.forEach(choosing.add);
      return folded;
    },
    runs: () => runsFromProofs(choosing.chosen(), graph, now, linesNow),
    layerOf: (test) => choosing.of(test)?.layer,
  };
}

export const keptProofsIn = (root: string, graph: Graph): KeptProofs =>
  keptProofs({ staged: STAGED, store: proofStore(root), graph, now: fileHashes(root, HASHED_PATHS), history: historyOf(root, HASHED_PATHS), linesNow: linesNowIn(root) });

export function evidenceIn(root: string, graph: Graph, say: (line: string) => void): Evidence {
  const store = proofStore(root);
  const kept = keptProofsIn(root, graph);
  foldedSaid(kept.folded).forEach(say);
  let read = 0;
  for (const _proof of kept.read()) read += 1;
  if (read === 0) throw new Error(`no proofs kept in ${store}: every vitest run through the tiers keeps what its tests prove, so run the tests the change affects (npm run coverage:gaps) or the tiers`);
  const { runs, failed } = kept.runs();
  say(`judged from ${runs.length + failed.length} test files' kept proofs, ${kept.folded.runs} of them new from ${kept.folded.ended} runs`);
  if (failed.length > 0) say(`${failed.length} test files failed their last run of this code, so their edges are unproven: ${failed.join(', ')}`);
  liveProofSaid(runs, store).forEach(say);
  return { ...besideRuns(root, graph), runs };
}

export function besideRuns(root: string, graph: Graph): Omit<Evidence, 'runs'> {
  const git = (args: readonly string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  const evidence = join(root, 'tests', 'coupling', 'evidence.json');
  const mutationRuns = existsSync(evidence) ? JSON.parse(readFileSync(evidence, 'utf8')) as KeptRun[] : [];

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
    churn,
    failures,
    unchecked,
    scores,
    versions: versionsOf(readFileSync(join(root, 'package-lock.json'), 'utf8'), readFileSync(join(root, 'dependencies.pins.json'), 'utf8')),
    faults: JSON.parse(readFileSync(join(root, 'tests', 'coupling', 'faults.json'), 'utf8')) as KnownFault[],
    mutationRuns,
  };
}
