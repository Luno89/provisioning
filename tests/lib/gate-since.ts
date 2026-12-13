import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { proofStore } from '../coupling/artifacts.js';
import { proofsIn } from '../coupling/proof-store.js';
import type { KeptProof } from '../coupling/proofs.js';
import { codeCommitOf, git, readRecord } from './gate-runs.js';
import { RELEASE_STEPS, releaseBase, scopesSince, SHIP_STEPS, shipBase, suiteFileOf, type Ancestor, type Base, type BaseFound, type GateStep, type Placing, type StepScope, type SuitePlacing } from './gates.js';

export type TierPlanner = (base: string) => NonNullable<Placing['tiers']>;

export type PlanSince = { none: string } | { base: Base; scopes: Record<string, StepScope> };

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

function planned(repo: string, commit: string, steps: readonly GateStep[], found: BaseFound, tierPlan: TierPlanner | undefined): PlanSince {
  if ('none' in found) return found;
  const base = found.base;
  const changed = git(repo, ['diff', '--name-only', '--no-renames', base.commit, commit]).split('\n').filter(Boolean);
  const proofs = proofsIn(proofStore(repo));
  const blobs = blobsAt(repo, base.commit);
  const suites: Record<string, SuitePlacing> = {};
  for (const step of steps) {
    const file = suiteFileOf(step.script);
    if (file === undefined) continue;
    suites[step.script] = { imports: importsOf(repo, file), proof: proofAt(file, proofs, blobs, base.commit) };
  }
  const tiers = tierPlan && steps.some((step) => step.script === GATHERING_SCRIPT) ? tierPlan(base.commit) : undefined;
  return { base, scopes: scopesSince(steps, { base, changed, suites, ...(tiers ? { tiers } : {}) }) };
}

export function shipPlanSince(repo: string, commit: string, now: Date, tierPlan: TierPlanner): PlanSince {
  const code = codeCommitOf(repo, commit);
  return planned(repo, commit, SHIP_STEPS, shipBase(ancestorsOf(repo, code), now), tierPlan);
}

export function releasePlanSince(repo: string, commit: string, now: Date): PlanSince {
  const code = codeCommitOf(repo, commit);
  return planned(repo, commit, RELEASE_STEPS, releaseBase(ancestorsOf(repo, code), now), undefined);
}
