const TIMESTAMPS = new Set(['createdAt', 'updatedAt']);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key, v]) => !TIMESTAMPS.has(key) && v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.map(([key, v]) => [key, canonical(v)]);
  }
  return value;
}

export function sameSeededRow(stored: unknown, desired: unknown): boolean {
  return JSON.stringify(canonical(stored)) === JSON.stringify(canonical(desired));
}
