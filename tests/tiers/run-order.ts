import { layerPlace } from '../lib/owed.js';
import type { Tier } from '../lib/timings.js';

export interface Orderable { file: string; group: number; layer: Tier; isolated: boolean; first: boolean; usual?: number | undefined }

const UNTIMED = -1;

export function inOrder<T extends Orderable>(files: readonly T[]): T[] {
  return [...files].sort((a, b) =>
    a.group - b.group
    || layerPlace(a.layer) - layerPlace(b.layer)
    || Number(b.isolated) - Number(a.isolated)
    || Number(b.first) - Number(a.first)
    || (a.usual ?? UNTIMED) - (b.usual ?? UNTIMED)
    || a.file.localeCompare(b.file));
}

export function failedLately(failures: readonly { at: string }[], passes: readonly string[]): boolean {
  const last = failures.at(-1)?.at;
  if (last === undefined) return false;
  return passes.length === 0 || Date.parse(last) > Math.min(...passes.map((at) => Date.parse(at)));
}
