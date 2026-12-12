import { basename } from 'node:path';
import type { Graph, Unit } from './graph.js';

export interface Found { asked: string; units: Unit[] }

export interface Missing { asked: string; why: string; near: string[] }

export interface Named { found: Found[]; missing: Missing[] }

const NEAREST = 8;

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

const ownName = (unit: Unit): string => unit.name.split('.').at(-1)!;

const matches = (unit: Unit, name: string): boolean => unit.name === name || ownName(unit) === name;

function nearestIn(units: readonly Unit[], name: string): string[] {
  const lower = name.toLowerCase();
  const ranked = units.map((unit) => {
    const own = ownName(unit).toLowerCase();
    return { unit, contains: own.includes(lower) || lower.includes(own) ? 0 : 1, distance: distance(lower, own) };
  });
  const sorted = ranked.sort((a, b) => a.contains - b.contains || a.distance - b.distance || a.unit.line - b.unit.line);
  return [...new Set(sorted.map(({ unit }) => `${unit.file}#${unit.name}`))].slice(0, NEAREST);
}

export function functionsNamed(graph: Graph, asked: readonly string[]): Named {
  const functions = Object.values(graph.units).filter((unit) => unit.name !== '(module)');
  const files = [...new Set(Object.values(graph.units).map((unit) => unit.file))].sort();
  const named: Named = { found: [], missing: [] };
  for (const one of asked) {
    const at = one.lastIndexOf('#');
    if (at <= 0 || at === one.length - 1) {
      named.missing.push({ asked: one, why: 'name a function as <file>#<function>', near: [] });
      continue;
    }
    const file = one.slice(0, at);
    const name = one.slice(at + 1);
    const inFile = functions.filter((unit) => unit.file === file);
    if (!files.includes(file)) {
      const sameName = functions.filter((unit) => matches(unit, name)).map((unit) => `${unit.file}#${unit.name}`);
      const sameFile = files.filter((other) => basename(other) === basename(file));
      named.missing.push({ asked: one, why: `the code graph holds no file ${file}`, near: [...new Set([...sameName, ...sameFile])].slice(0, NEAREST) });
      continue;
    }
    const units = inFile.filter((unit) => matches(unit, name)).sort((a, b) => a.line - b.line || a.column - b.column);
    if (units.length === 0) named.missing.push({ asked: one, why: `${file} holds no function ${name}`, near: nearestIn(inFile, name) });
    else named.found.push({ asked: one, units });
  }
  return named;
}
