const NOTHING: ReadonlySet<string> = new Set();

function ordered(value: unknown, leftOut: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => ordered(entry, leftOut));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([key, held]) => held !== undefined && !leftOut.has(key))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, held]) => [key, ordered(held, leftOut)]));
  }
  return value;
}

export const canonicalJson = (value: unknown, options: { leftOut?: ReadonlySet<string> | undefined; indent?: number | undefined } = {}): string =>
  JSON.stringify(ordered(value, options.leftOut ?? NOTHING), null, options.indent) ?? 'null';
