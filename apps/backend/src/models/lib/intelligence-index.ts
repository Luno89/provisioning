const INDEX_FIELDS = [
  'artificial_analysis_intelligence_index',
  'artificialAnalysisIntelligenceIndex',
  'intelligence_index',
  'intelligenceIndex',
] as const;

export interface AaModel {
  id?: string;
  slug?: string;
  name?: string;
  evaluations?: Record<string, unknown> | undefined;
  [key: string]: unknown;
}

export function indexOf(model: AaModel): number | undefined {
  const wells: (Record<string, unknown> | undefined)[] = [model, model.evaluations];
  for (const well of wells) {
    if (!well) continue;
    for (const field of INDEX_FIELDS) {
      const raw = well[field];
      const n = typeof raw === 'string' ? Number(raw) : raw;
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n;
    }
  }
  return undefined;
}

export function normalizeModelKey(id: string): string {
  const slash = id.indexOf('/');
  const bare = slash > 0 ? id.slice(slash + 1) : id;
  return bare.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function buildIntelligenceIndex(models: readonly AaModel[]): Map<string, number> {
  const index = new Map<string, number>();
  for (const model of models) {
    const score = indexOf(model);
    if (score === undefined) continue;
    for (const naming of [model.slug, model.id, model.name]) {
      if (!naming) continue;
      const key = normalizeModelKey(naming);
      if (key && !index.has(key)) index.set(key, score);
    }
  }
  return index;
}

export function intelligenceFor(
  gatewayModelId: string,
  index: ReadonlyMap<string, number>,
): number | undefined {
  return index.get(normalizeModelKey(gatewayModelId));
}
