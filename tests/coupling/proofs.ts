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

type Standing = 'current' | 'older' | 'ranNothing';

type Newest = Partial<Record<Standing, KeptProof>>;

export interface Choosing { add: (proof: KeptProof) => void; of: (test: string) => KeptProof | undefined; chosen: () => KeptProof[] }

export function choosingProofs(now: Hashes, inHistory: InHistory, everHeld: Hashed): Choosing {
  const byTest = new Map<string, Newest>();
  const standingOf = (proof: KeptProof): Standing | undefined => {
    let current = true;
    let ranAny = false;
    const held = (file: string, hash: string | undefined): boolean => {
      if (hash !== undefined && now[file] === hash) return true;
      current = false;
      return hash !== undefined && inHistory(file, hash);
    };
    if (proof.test !== STARTUP && (now[proof.test] === undefined || !held(proof.test, proof.testHash))) return undefined;
    const ran = proof.ran ?? {};
    for (const side of [ran, proof.files]) {
      for (const file in side) {
        if (side !== ran && ran[file] !== undefined) continue;
        if (now[file] === undefined && !everHeld(file)) continue;
        ranAny = true;
        if (!held(file, side[file])) return undefined;
      }
    }
    if (!ranAny) return 'ranNothing';
    return current ? 'current' : 'older';
  };
  const chosenOf = ({ current, older, ranNothing }: Newest): KeptProof => {
    const judged = current ?? older;
    return ranNothing !== undefined && (judged === undefined || ranNothing.at > judged.at) ? ranNothing : judged!;
  };
  return {
    add: (proof) => {
      const standing = standingOf(proof);
      if (standing === undefined) return;
      const newest = byTest.get(proof.test) ?? {};
      const best = newest[standing];
      if (best === undefined || proof.at > best.at) newest[standing] = proof;
      byTest.set(proof.test, newest);
    },
    of: (test) => { const newest = byTest.get(test); return newest && chosenOf(newest); },
    chosen: () => [...byTest.keys()].sort().map((test) => chosenOf(byTest.get(test)!)),
  };
}

export function chosenProofs(kept: Iterable<KeptProof>, now: Hashes, inHistory: InHistory, everHeld: Hashed): KeptProof[] {
  const choosing = choosingProofs(now, inHistory, everHeld);
  for (const proof of kept) choosing.add(proof);
  return choosing.chosen();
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
