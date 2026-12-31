import { proofStore } from '../coupling/artifacts.js';
import { importsOf, readIn, referencingIn } from './imports.js';
import { proofsIn } from '../coupling/proof-store.js';
import type { KeptProof } from '../coupling/proofs.js';
import { changeBetween } from '../coupling/impact.js';
import { plannedRerun } from '../coupling/rerun.js';
import { codeCommitOf, git, readRecord } from './gate-runs.js';
import { GATED_STEPS, isWhole, scopeOfStep, scriptReaders, SHELL_SCRIPT, SHIP_STEPS, shortName, SOAK_STEPS, stepBases, suiteFileOf, type Ancestor, type GateStep, type StepPlacing, type StepScope, type SuitePlacing } from './gates.js';

export type TierPlanner = (base: string, failed: readonly string[]) => NonNullable<StepPlacing['tiers']>;


function ancestorsOf(repo: string, commit: string): Ancestor[] {
  return git(repo, ['rev-list', commit]).split('\n').filter((line) => line && line !== commit).map((ancestor) => ({ commit: ancestor, record: readRecord(repo, ancestor) }));
}

function blobsAt(repo: string, commit: string): Map<string, string> {
  const blobs = new Map<string, string>();
  for (const line of git(repo, ['ls-tree', '-r', commit]).split('\n').filter(Boolean)) {
    const [meta, path] = line.split('\t');
    blobs.set(path!, meta!.split(' ')[2]!);
  }
  return blobs;
}

function proofAt(suite: string, proofs: readonly KeptProof[], blobs: ReadonlyMap<string, string>, base: string): SuitePlacing['proof'] {
  const passed = proofs.filter((proof) => proof.test === suite && proof.passed);
  if (passed.length === 0) return { none: 'it keeps no proof of what it runs' };
  const named = passed.filter((proof) => proof.ran !== undefined);
  if (named.length === 0) return { none: 'its kept proofs predate naming every file a run ran' };
  const current = named.filter((proof) => Object.entries(proof.ran!).every(([file, hash]) => blobs.get(file) === hash)).sort((a, b) => b.at.localeCompare(a.at));
  const newest = current[0];
  return newest ? { ran: Object.keys(newest.ran!).sort() } : { none: `its kept proofs are of other code than ${base.slice(0, 12)}` };
}

const GATHERING_SCRIPT = 'test:integration:coupled';

type Placer = (step: GateStep, base: string, changed: readonly string[]) => Pick<StepPlacing, 'changed' | 'shellReaders' | 'suite'>;

function placerIn(repo: string, steps: readonly GateStep[]): Placer {
  const proofs = proofsIn(proofStore(repo), steps.flatMap((step) => suiteFileOf(step.script) ?? []));
  const blobsSince = new Map<string, Map<string, string>>();
  const blobs = (base: string): Map<string, string> => {
    if (!blobsSince.has(base)) blobsSince.set(base, blobsAt(repo, base));
    return blobsSince.get(base)!;
  };
  const referencing = referencingIn(repo);
  const read = readIn(repo);
  return (step, base, changed) => {
    const file = suiteFileOf(step.script);
    const suite: SuitePlacing | undefined = file === undefined ? undefined : { imports: importsOf(repo, file), proof: proofAt(file, proofs, blobs(base), base) };
    const shellReaders = Object.fromEntries(changed.filter((path) => SHELL_SCRIPT.test(path)).map((path) => [path, scriptReaders(path, referencing, read).readers]));
    return { changed, shellReaders, ...(suite ? { suite } : {}) };
  };
}

function planned(repo: string, commit: string, steps: readonly GateStep[], tierPlan: TierPlanner | undefined): Record<string, StepScope> {
  const bases = stepBases(steps, ancestorsOf(repo, codeCommitOf(repo, commit)));
  const changedSince = new Map<string, string[]>();
  const changed = (base: string): string[] => {
    if (!changedSince.has(base)) changedSince.set(base, git(repo, ['diff', '--name-only', '--no-renames', base, commit]).split('\n').filter(Boolean));
    return changedSince.get(base)!;
  };
  const placed = placerIn(repo, steps);
  const scopes: Record<string, StepScope> = {};
  for (const step of steps) {
    const found = bases[step.script]!;
    if (isWhole(step) || 'none' in found) {
      scopes[step.script] = scopeOfStep(step, 'none' in found ? found : { base: found.base, changed: [] });
      continue;
    }
    const base = found.base;
    const tiers = tierPlan && step.script === GATHERING_SCRIPT ? tierPlan(base.commit, base.failedFiles ?? []) : undefined;
    scopes[step.script] = scopeOfStep(step, { base, ...placed(step, base.commit, changed(base.commit)), ...(tiers ? { tiers } : {}) });
  }
  return scopes;
}

export interface SuiteReached { suite: string; because: string; noProof?: string }

export function suitesReaching(repo: string, base: string, changed: readonly string[]): SuiteReached[] {
  const placed = placerIn(repo, SOAK_STEPS);
  return SOAK_STEPS.flatMap(({ neverCarried: _always, ...step }): SuiteReached[] => {
    const placing = placed(step, base, changed);
    const scope = scopeOfStep(step, { base: { commit: base, passedAt: undefined }, ...placing });
    if (scope.ran !== 'full') return [];
    const proof = placing.suite?.proof;
    return [{ suite: shortName(step.script), because: scope.because, ...(proof && 'none' in proof && scope.because.endsWith(proof.none) ? { noProof: proof.none } : {}) }];
  });
}

export const shipPlanSince = (repo: string, commit: string, tierPlan: TierPlanner): Record<string, StepScope> =>
  planned(repo, commit, SHIP_STEPS, tierPlan);

export const soakPlanSince = (repo: string, commit: string, tierPlan: TierPlanner): Record<string, StepScope> =>
  planned(repo, commit, GATED_STEPS, tierPlan);

export const tierPlannerOf = (repo: string, commit: string): TierPlanner => (base, failed) => {
  const plan = plannedRerun(changeBetween(repo, base, commit), failed);
  return plan.full ? plan : { full: false, files: plan.files.length, of: plan.of };
};
