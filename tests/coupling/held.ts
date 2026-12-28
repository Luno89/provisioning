import { heldTo, type CodeUnit, type Judgement, type UntestedList } from '@koala/coupling';
import { UNTESTED_LIST } from './accepted.js';

export type HeldMode = 'judge' | 'gate' | 'prune';

export const PRUNE = '--prune';
export const GATE = '--gate';
export const PRUNE_COMMAND = 'npm run coupling:prune';

export const modeOf = (args: readonly string[]): HeldMode => (args.includes(PRUNE) ? 'prune' : args.includes(GATE) ? 'gate' : 'judge');

export interface HeldJudged { lines: string[]; refused: boolean; write?: UntestedList }

const LIVE = 'vm';
const keyOf = (unit: CodeUnit): string => `${unit.file}#${unit.name}`;

export function heldJudged(judged: Pick<Judgement, 'untested' | 'provenOnlyLive' | 'functions'>, list: UntestedList, mode: HeldMode): HeldJudged {
  const onlyLive = judged.functions.filter((unit) => unit.runAt.length > 0 && unit.runAt.every((layer) => layer === LIVE));
  const held = heldTo(judged.untested, list, [...judged.provenOnlyLive, ...onlyLive]);
  const live = new Set(onlyLive.map(keyOf));
  const kept = heldTo(judged.untested, list, judged.provenOnlyLive).fixed
    .filter((fixed) => live.has(fixed.key) && (held.fixed.find((one) => one.key === fixed.key)?.now ?? list[fixed.key]!) > fixed.now)
    .map((fixed) => fixed.key)
    .sort();
  const lines = [
    ...held.added.map((added) => `new untested function: ${added.key} (${added.was} -> ${added.now}), no test runs line${added.lines.length === 1 ? '' : 's'} ${added.lines.join(', ')}`),
    ...held.fixed.map((fixed) => `now tested or gone, prune it: ${fixed.key} (${fixed.was} -> ${fixed.now})`),
    ...kept.map((key) => `run only while a live suite ran, which comes and goes, so it stays on the untested list until a tier test runs it: ${key}`),
  ];
  if (held.added.length > 0) return { lines, refused: true };
  if (mode === 'prune') {
    const pruned = Object.entries(list).flatMap(([key, was]): Array<[string, number]> => {
      const now = held.fixed.find((fixed) => fixed.key === key)?.now ?? was;
      return now > 0 ? [[key, now]] : [];
    });
    return { lines, refused: false, write: Object.fromEntries(pruned) };
  }
  if (mode === 'gate' && held.fixed.length > 0) {
    return { lines: [...lines, `${held.fixed.length} ${held.fixed.length === 1 ? 'entry' : 'entries'} can leave the untested list, which a gate never rewrites: run ${PRUNE_COMMAND} and commit ${UNTESTED_LIST}`], refused: false };
  }
  return { lines, refused: mode === 'judge' && held.fixed.length > 0 };
}
