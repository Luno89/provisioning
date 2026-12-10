export interface Miss { at: Date; what: string; status?: number | undefined }

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

const isTransient = (miss: Miss): boolean => miss.status === undefined || TRANSIENT_STATUSES.has(miss.status);

export function droppedPastGap(misses: readonly Miss[], allowedMs: number): string[] {
  if (!misses.length) return [];
  if (allowedMs <= 0) return misses.map((miss) => miss.what);
  if (misses.some((miss) => !isTransient(miss))) return misses.map((miss) => miss.what);
  const times = misses.map((miss) => miss.at.getTime());
  return Math.max(...times) - Math.min(...times) < allowedMs ? [] : misses.map((miss) => miss.what);
}
