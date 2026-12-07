export interface Miss { at: Date; what: string }

export function droppedPastGap(misses: readonly Miss[], allowedMs: number): string[] {
  if (!misses.length) return [];
  const times = misses.map((miss) => miss.at.getTime());
  return Math.max(...times) - Math.min(...times) < allowedMs ? [] : misses.map((miss) => miss.what);
}
