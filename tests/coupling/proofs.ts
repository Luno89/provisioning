import type { Layer, Run } from '@koala/coupling';
import type { Ran } from './collect.js';
import type { Graph } from './graph.js';
import { layerOfRun, linkPaths, pathTaken, runsOf } from './v2.js';

import { STARTUP } from './staged.js';

export { blobHash } from './staged.js';

export interface StagedRun { test: string; at: string; passed: boolean; parts: Ran[]; versions: Record<string, string>; testHash?: string; unfinished?: true }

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
    const { testHash } = run;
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

export type InHistory = (file: string, hash: string) => boolean;

export type Hashed = (file: string) => boolean;

const ranBy = (proof: KeptProof, hashed: Hashed): Array<[string, string]> => Object.entries({ ...proof.files, ...proof.ran }).filter(([file]) => hashed(file));

const sidesOf = (proof: KeptProof, hashed: Hashed): Array<[string, string | undefined]> =>
  [...(proof.test === STARTUP ? [] : [[proof.test, proof.testHash] as [string, string | undefined]]), ...ranBy(proof, hashed)];

const ranNothing = (proof: KeptProof, hashed: Hashed): boolean => ranBy(proof, hashed).length === 0;

const fullyCurrent = (proof: KeptProof, now: Hashes, hashed: Hashed): boolean => !ranNothing(proof, hashed) && sidesOf(proof, hashed).every(([file, hash]) => now[file] === hash);

const ofThisTree = (proof: KeptProof, now: Hashes, inHistory: InHistory, hashed: Hashed): boolean =>
  (proof.test === STARTUP || now[proof.test] !== undefined)
  && sidesOf(proof, hashed).every(([file, hash]) => hash !== undefined && (now[file] === hash || inHistory(file, hash)));

const newestOf = (proofs: readonly KeptProof[]): KeptProof | undefined =>
  proofs.reduce<KeptProof | undefined>((best, proof) => (best === undefined || proof.at > best.at ? proof : best), undefined);

export function chosenProofs(kept: readonly KeptProof[], now: Hashes, inHistory: InHistory, everHeld: Hashed): KeptProof[] {
  const hashed: Hashed = (file) => now[file] !== undefined || everHeld(file);
  const byTest = new Map<string, KeptProof[]>();
  for (const proof of kept) {
    if (!ofThisTree(proof, now, inHistory, hashed)) continue;
    byTest.set(proof.test, [...(byTest.get(proof.test) ?? []), proof]);
  }
  return [...byTest.keys()].sort().map((test) => {
    const proofs = byTest.get(test)!;
    const ofCode = proofs.filter((proof) => !ranNothing(proof, hashed));
    const judged = newestOf(ofCode.filter((proof) => fullyCurrent(proof, now, hashed))) ?? newestOf(ofCode);
    const endedSince = newestOf(proofs.filter((proof) => ranNothing(proof, hashed) && (judged === undefined || proof.at > judged.at)));
    return (endedSince ?? judged)!;
  });
}

export interface FromProofs { runs: Run[]; failed: string[] }

export type LineNow = (line: number) => number | undefined;

export type LinesNow = (file: string, was: string, now: string) => LineNow | undefined;

export function linesAcross(diff: string): LineNow {
  const hunks: Array<{ from: number; removed: number; added: number }> = [];
  for (const line of diff.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) hunks.push({ from: Number(hunk[1]), removed: hunk[2] === undefined ? 1 : Number(hunk[2]), added: hunk[3] === undefined ? 1 : Number(hunk[3]) });
  }
  return (line) => {
    let shift = 0;
    for (const { from, removed, added } of hunks) {
      if (removed > 0 && line >= from && line < from + removed) return undefined;
      if (removed === 0 ? line > from : line >= from + removed) shift += added - removed;
    }
    return line + shift;
  };
}

const POSITIONED = /^(.*):(\d+):(\d+)$/;

function carried(id: string, across: ReadonlyMap<string, LineNow | undefined>, graph: Graph): string[] {
  const at = POSITIONED.exec(id);
  if (!at || !across.has(at[1]!)) return [id];
  const lineNow = across.get(at[1]!);
  if (lineNow === undefined) return [id];
  const line = lineNow(Number(at[2]));
  const moved = line === undefined ? undefined : `${at[1]}:${line}:${at[3]}`;
  return moved !== undefined && graph.units[moved] !== undefined ? [moved] : [];
}

export function unitsNow(proof: KeptProof, staleFiles: ReadonlyArray<readonly [file: string, was: string]>, graph: Graph, now: Hashes, linesNow: LinesNow): string[] {
  const ranIn = new Set(proof.units.map((id) => POSITIONED.exec(id)?.[1]));
  const across = new Map(staleFiles.flatMap(([file, was]): Array<[string, LineNow | undefined]> => {
    const is = now[file];
    return is === undefined || !ranIn.has(file) ? [] : [[file, linesNow(file, was, is)]];
  }));
  return proof.units.flatMap((id) => carried(id, across, graph));
}

export function runsFromProofs(chosen: readonly KeptProof[], graph: Graph, now: Hashes, linesNow: LinesNow): FromProofs {
  const unitsByFile = new Map<string, string[]>();
  for (const unit of Object.values(graph.units)) unitsByFile.set(unit.file, [...(unitsByFile.get(unit.file) ?? []), unit.id]);
  const runs: Run[] = [];
  const failed: string[] = [];
  for (const proof of chosen) {
    if (!proof.passed) {
      failed.push(proof.test);
      continue;
    }
    const staleFiles = Object.entries(proof.files).filter(([file, hash]) => now[file] !== hash);
    const units = unitsNow(proof, staleFiles, graph, now, linesNow);
    const expired = staleFiles.flatMap(([file]) => unitsByFile.get(file) ?? []).sort();
    runs.push({ test: proof.test, layer: proof.layer, units, links: proof.links, versions: proof.versions, ...(expired.length > 0 ? { expired } : {}) });
  }
  return { runs, failed };
}
