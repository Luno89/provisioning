import type { Layer, Run } from '@koala/coupling';
import type { Ran } from './collect.js';
import type { Graph } from './graph.js';
import { layerOfRun, linkPaths, pathTaken, runsOf } from './v2.js';

export { blobHash } from './staged.js';

export interface StagedRun { test: string; at: string; passed: boolean; parts: Ran[]; versions: Record<string, string>; unfinished?: true }

export interface KeptProof {
  test: string;
  at: string;
  passed: boolean;
  layer: Layer;
  testHash?: string;
  files: Record<string, string>;
  ran?: Record<string, string>;
  versions: Record<string, string>;
  links: string[];
  units: string[];
}

type Hashes = Readonly<Record<string, string>>;

const unchangedSince = (part: Ran, now: Hashes): Ran => ({
  testFile: part.testFile,
  files: Object.fromEntries(Object.entries(part.files).filter(([file]) => part.hashes?.[file] !== undefined && part.hashes[file] === now[file])),
});

export function foldRuns(graph: Graph, staged: readonly StagedRun[], now: Hashes): KeptProof[] {
  const keyOf = (index: number): string => `${index}:${staged[index]!.test}`;
  const keyed = (part: Ran, index: number): Ran => ({ ...part, testFile: keyOf(index) });
  const usable = staged.flatMap((run, index) => run.parts.map((part) => keyed(unchangedSince(part, now), index)));
  const taken = staged.flatMap((run, index) => run.parts.map((part) => keyed(part, index)));
  const found = new Map(runsOf(graph, usable, taken).map((run) => [run.test, run]));
  const paths = linkPaths(graph);
  return staged.map((run, index): KeptProof => {
    const proven = found.get(keyOf(index));
    const links = proven?.links ?? [];
    const files: Record<string, string> = {};
    for (const part of run.parts) for (const file of Object.keys(unchangedSince(part, now).files)) files[file] = part.hashes![file]!;
    const ran: Record<string, string> = {};
    for (const part of run.parts) for (const file of Object.keys(part.files)) if (part.hashes?.[file] !== undefined) ran[file] = part.hashes[file];
    const modules = new Set(links.map((link) => (paths.get(link)?.[0] ?? '').replace(/!fails$/, '')).filter(Boolean));
    const testHash = run.parts.map((part) => part.hashes?.[run.test]).find((hash) => hash !== undefined);
    return {
      test: run.test,
      at: run.at,
      passed: run.passed,
      layer: proven?.layer ?? layerOfRun(pathTaken(run.test, run.parts)),
      ...(testHash ? { testHash } : {}),
      files,
      ran,
      versions: Object.fromEntries(Object.entries(run.versions).filter(([module]) => modules.has(module))),
      links,
      units: proven?.units ?? [],
    };
  });
}

const fullyCurrent = (proof: KeptProof, now: Hashes): boolean =>
  (proof.testHash === undefined || now[proof.test] === proof.testHash) && Object.entries(proof.files).every(([file, hash]) => now[file] === hash);

const newestOf = (proofs: readonly KeptProof[]): KeptProof | undefined =>
  proofs.reduce<KeptProof | undefined>((best, proof) => (best === undefined || proof.at > best.at ? proof : best), undefined);

export function chosenProofs(kept: readonly KeptProof[], now: Hashes): KeptProof[] {
  const byTest = new Map<string, KeptProof[]>();
  for (const proof of kept) {
    if (proof.testHash !== undefined && now[proof.test] === undefined) continue;
    byTest.set(proof.test, [...(byTest.get(proof.test) ?? []), proof]);
  }
  return [...byTest.keys()].sort().map((test) => {
    const proofs = byTest.get(test)!;
    return newestOf(proofs.filter((proof) => fullyCurrent(proof, now))) ?? newestOf(proofs)!;
  });
}

export interface FromProofs { runs: Run[]; failed: string[] }

export function runsFromProofs(chosen: readonly KeptProof[], graph: Graph, now: Hashes): FromProofs {
  const unitsByFile = new Map<string, string[]>();
  for (const unit of Object.values(graph.units)) unitsByFile.set(unit.file, [...(unitsByFile.get(unit.file) ?? []), unit.id]);
  const runs: Run[] = [];
  const failed: string[] = [];
  for (const proof of chosen) {
    if (!proof.passed) {
      failed.push(proof.test);
      continue;
    }
    const stale = Object.entries(proof.files).filter(([file, hash]) => now[file] !== hash).flatMap(([file]) => unitsByFile.get(file) ?? []);
    const expired = [...stale].sort();
    runs.push({ test: proof.test, layer: proof.layer, units: proof.units, links: proof.links, versions: proof.versions, ...(expired.length > 0 ? { expired } : {}) });
  }
  return { runs, failed };
}
