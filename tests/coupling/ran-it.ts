import { ownTestsOf } from '../lib/owed.js';
import { HASHED_PATHS, proofStore } from './artifacts.js';
import type { Graph } from './graph.js';
import { everyPathOf, fileHashes, historyOf, linesNowIn, unitsReaching, type Change } from './impact.js';
import { eachProof } from './proof-store.js';
import { unitsNow, type InHistory, type KeptProof, type LinesNow } from './proofs.js';

export interface Wanted { changed: ReadonlySet<string>; callers: ReadonlySet<string> }

export interface RanIt {
  functions: ReadonlyMap<string, ReadonlySet<string>>;
  files: ReadonlyMap<string, ReadonlySet<string>>;
  proven: ReadonlySet<string>;
}

export interface RanWorld { graph: Graph; now: Readonly<Record<string, string>>; inHistory: InHistory; linesNow: LinesNow }

export function wantedFor(graph: Graph, change: Change): Wanted {
  const changed = new Set(everyPathOf(change));
  const own = Object.values(graph.units).filter((unit) => changed.has(unit.file)).map((unit) => unit.id);
  return { changed, callers: unitsReaching(graph, own) };
}

const testFileOf = (test: string): string => (test.endsWith('.bats') ? ownTestsOf([test], () => true)[0]! : test);

export function ranIt(proofs: Iterable<KeptProof>, { changed, callers }: Wanted, { graph, now, inHistory, linesNow }: RanWorld): RanIt {
  const functions = new Map<string, Set<string>>();
  const files = new Map<string, Set<string>>();
  const proven = new Set<string>();
  const add = (into: Map<string, Set<string>>, key: string, test: string): void => { into.set(key, (into.get(key) ?? new Set()).add(test)); };
  for (const proof of proofs) {
    const loaded = { ...proof.files, ...proof.ran };
    if (Object.keys(loaded).length === 0) continue;
    const test = testFileOf(proof.test);
    proven.add(test);
    const ofThisTree = (file: string): boolean => loaded[file] !== undefined && (now[file] === loaded[file] || inHistory(file, loaded[file]!));
    const mine = [...changed].filter(ofThisTree);
    for (const file of mine) add(files, file, test);
    const sure = new Set([...mine, ...Object.keys(proof.files).filter((file) => !changed.has(file) && proof.files[file] === now[file])]);
    const stale = mine.flatMap((file): Array<[string, string]> => (proof.files[file] === undefined || proof.files[file] === now[file] ? [] : [[file, proof.files[file]!]]));
    for (const id of unitsNow(proof, stale, graph, now, linesNow)) {
      const file = graph.units[id]?.file;
      if (callers.has(id) && file !== undefined && sure.has(file)) add(functions, id, test);
    }
  }
  return { functions, files, proven };
}

export function ranHere(root: string, graph: Graph, change: Change): RanIt {
  const wanted = wantedFor(graph, change);
  const { inHistory } = historyOf(root, [...wanted.changed]);
  return ranIt(eachProof(proofStore(root)), wanted, { graph, now: fileHashes(root, HASHED_PATHS), inHistory, linesNow: linesNowIn(root) });
}
