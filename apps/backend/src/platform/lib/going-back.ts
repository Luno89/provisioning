export interface OneWayChange {
  name: string;
  made(): Promise<string | undefined>;
}

export function namesUnderstood(list: string | undefined): string[] {
  if (list === undefined) return [];
  const names: unknown = JSON.parse(list);
  if (!Array.isArray(names) || !names.every((name): name is string => typeof name === 'string')) {
    throw new Error(`a release lists the one-way changes it understands as an array of names, not ${list.trim()}`);
  }
  return names;
}

export async function whyNotBack(changes: readonly OneWayChange[], understood: readonly string[]): Promise<string[]> {
  const reasons: string[] = [];
  for (const change of changes) {
    if (understood.includes(change.name)) continue;
    const made = await change.made();
    if (made !== undefined) reasons.push(made);
  }
  return reasons;
}
