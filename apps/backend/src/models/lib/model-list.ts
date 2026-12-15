import { at, isRecord, type JsonRecord, listAt, textAt } from '../../platform/lib/json-shapes.js';
import type { AaModel } from './intelligence-index.js';

export interface ModelEntry {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
}

export interface ModelPricing {
  promptPerMTok: number;
  completionPerMTok: number;
}

export interface ListedModel {
  id: string;
  label: string;
  contextTokens?: number;
  pricing?: ModelPricing;
}

function perMillion(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const perToken = Number(raw);
  if (!Number.isFinite(perToken) || perToken < 0) return undefined;
  return perToken * 1_000_000;
}

const priceText = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined;

export const aaModelOf = (record: JsonRecord): AaModel => {
  const { id, slug, name, evaluations, ...rest } = record;
  return {
    ...rest,
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof slug === 'string' ? { slug } : {}),
    ...(typeof name === 'string' ? { name } : {}),
    ...(isRecord(evaluations) ? { evaluations } : {}),
  };
};

function modelEntryOf(raw: unknown): ModelEntry | undefined {
  const id = textAt(raw, 'id');
  if (!id) return undefined;
  const name = textAt(raw, 'name');
  const context = at(raw, 'context_length');
  const pricing = at(raw, 'pricing');
  const prompt = priceText(at(pricing, 'prompt'));
  const completion = priceText(at(pricing, 'completion'));
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(typeof context === 'number' ? { context_length: context } : {}),
    ...(pricing !== undefined ? { pricing: { ...(prompt !== undefined ? { prompt } : {}), ...(completion !== undefined ? { completion } : {}) } } : {}),
  };
}

export function pricingOf(entry: ModelEntry): ModelPricing | undefined {
  const promptPerMTok = perMillion(entry.pricing?.prompt);
  const completionPerMTok = perMillion(entry.pricing?.completion);
  if (promptPerMTok === undefined || completionPerMTok === undefined) return undefined;
  return { promptPerMTok, completionPerMTok };
}

export function listedModels(body: unknown): ListedModel[] {
  const listed = at(body, 'data') !== undefined ? listAt(body, 'data') : listAt(body, 'models');
  return listed.map(modelEntryOf).filter((m): m is ModelEntry => m !== undefined).map((m) => {
    const pricing = pricingOf(m);
    return {
      id: m.id,
      label: m.name ?? m.id,
      ...(m.context_length ? { contextTokens: m.context_length } : {}),
      ...(pricing ? { pricing } : {}),
    };
  });
}
