import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { proofStore } from '../coupling/artifacts.js';
import { proofsIn } from '../coupling/proof-store.js';
import type { KeptProof } from '../coupling/proofs.js';
import { changeBetween } from '../coupling/impact.js';
import { plannedRerun } from '../coupling/rerun.js';
import { codeCommitOf, git, readRecord } from './gate-runs.js';
import { isWhole, RELEASE_STEPS, scopeOfStep, SHIP_STEPS, stepBases, suiteFileOf, type Ancestor, type GateStep, type StepPlacing, type StepScope, type SuitePlacing } from './gates.js';

export type TierPlanner = (base: string, failed: readonly string[]) => NonNullable<StepPlacing['tiers']>;

const TESTS_CONFIG = 'tests/tsconfig.json';

function compilerOptionsOf(repo: string): ts.CompilerOptions {
  const file = join(repo, TESTS_CONFIG);
  if (!existsSync(file)) throw new Error(`${TESTS_CONFIG} is not in ${repo}, so what a suite imports cannot be resolved`);
  const parsed = ts.getParsedCommandLineOfConfigFile(file, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')); } });
  if (!parsed) throw new Error(`${TESTS_CONFIG} could not be read`);
  return parsed.options;
}

export function importsOf(repo: string, entry: string): string[] {
  const options = compilerOptionsOf(repo);
  const root = realpathSync(repo);
  const reached = new Set<string>();
  const waiting = [entry];
  for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    const at = join(root, file);
    const found = ts.preProcessFile(readFileSync(at, 'utf8'), true, true);
    for (const imported of found.importedFiles) {
      const resolved = ts.resolveModuleName(imported.fileName, at, options, ts.sys).resolvedModule?.resolvedFileName;
      if (resolved === undefined || resolved.endsWith('.d.ts')) continue;
      const path = relative(root, realpathSync(resolved));
      if (path.startsWith('..') || path.includes('node_modules/')) continue;
      if (!reached.has(path)) waiting.push(path);
    }
  }
  return [...reached].sort();
}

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

function planned(repo: string, commit: string, steps: readonly GateStep[], tierPlan: TierPlanner | undefined): Record<string, StepScope> {
  const bases = stepBases(steps, ancestorsOf(repo, codeCommitOf(repo, commit)));
  const proofs = proofsIn(proofStore(repo));
  const changedSince = new Map<string, string[]>();
  const blobsSince = new Map<string, Map<string, string>>();
  const changed = (base: string): string[] => {
    if (!changedSince.has(base)) changedSince.set(base, git(repo, ['diff', '--name-only', '--no-renames', base, commit]).split('\n').filter(Boolean));
    return changedSince.get(base)!;
  };
  const blobs = (base: string): Map<string, string> => {
    if (!blobsSince.has(base)) blobsSince.set(base, blobsAt(repo, base));
    return blobsSince.get(base)!;
  };
  const scopes: Record<string, StepScope> = {};
  for (const step of steps) {
    const found = bases[step.script]!;
    if (isWhole(step) || 'none' in found) {
      scopes[step.script] = scopeOfStep(step, 'none' in found ? found : { base: found.base, changed: [] });
      continue;
    }
    const base = found.base;
    const file = suiteFileOf(step.script);
    const suite: SuitePlacing | undefined = file === undefined ? undefined : { imports: importsOf(repo, file), proof: proofAt(file, proofs, blobs(base.commit), base.commit) };
    const tiers = tierPlan && step.script === GATHERING_SCRIPT ? tierPlan(base.commit, base.failedFiles ?? []) : undefined;
    scopes[step.script] = scopeOfStep(step, { base, changed: changed(base.commit), ...(tiers ? { tiers } : {}), ...(suite ? { suite } : {}) });
  }
  return scopes;
}

export const shipPlanSince = (repo: string, commit: string, tierPlan: TierPlanner): Record<string, StepScope> =>
  planned(repo, commit, SHIP_STEPS, tierPlan);

export const planSince = (repo: string, commit: string, steps: readonly GateStep[], tierPlan: TierPlanner): Record<string, StepScope> =>
  planned(repo, commit, steps, tierPlan);

export const tierPlannerOf = (repo: string, commit: string): TierPlanner => (base, failed) => {
  const plan = plannedRerun(changeBetween(repo, base, commit), failed);
  return plan.full ? plan : { full: false, files: plan.files.length, of: plan.of };
};

export const releasePlanSince = (repo: string, commit: string): Record<string, StepScope> =>
  planned(repo, commit, RELEASE_STEPS, undefined);
