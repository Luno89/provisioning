import type { ModelServerAppType } from '../../platform/index.js';
import { linearPattern, type LinearPattern } from '../../platform/lib/linear-patterns.js';
import { cardParsersIn } from './model-card-parsers.js';
import { parsersForImageNames } from './tool-call-parser-rules.js';

export type TemplateMarker = { contains: string } | { matches: string };

export interface ToolCallParser {
  parser: string;
  label: string;
  template: TemplateMarker[];
  names: string[];
  shipped: boolean;
}

export interface ToolCallParserChoice {
  parser: string;
  label: string;
}

export type ChatTemplate = { template: string } | { none: true };

export type TemplateParserPick = { parser: string; from: 'template' | 'name' } | { problem: string };

export type ParserDecisionSource = 'card' | 'template' | 'name' | 'user';

export type ParserPick =
  | {
      parser: string;
      source: 'card' | 'template' | 'name';
      sourceLabel: string;
      image: string;
      hfRevision: string;
      checkedAt: string;
      cached: boolean;
      availableParsers: ToolCallParserChoice[];
    }
  | {
      source: 'ask';
      problem: string;
      unsupportedFromCard?: string[] | undefined;
      image: string;
      hfRevision?: string | undefined;
      checkedAt?: string | undefined;
      cached?: boolean | undefined;
      availableParsers: ToolCallParserChoice[];
    }
  | {
      source: 'not-needed';
      reason: string;
      image: string;
      checkedAt: string;
      cached: boolean;
      availableParsers: ToolCallParserChoice[];
    };

export interface ImageToolParsers {
  image: string;
  appType: ModelServerAppType;
  parsers: string[];
  source: 'pinned' | 'probed';
  discoveredAt: string;
}

export type CachedParserDecision =
  | { source: 'card' | 'template' | 'name'; parser: string }
  | { source: 'ask'; problem: string; unsupportedFromCard?: string[] | undefined }
  | { source: 'not-needed'; reason: string };

export interface CachedModelToolParser {
  id: string;
  model: string;
  ref: string;
  hfRevision: string;
  image: string;
  appType: ModelServerAppType;
  tokenScope: string;
  ownerId?: string | undefined;
  decision: CachedParserDecision;
  checkedAt: string;
}

const SOURCE_LABELS: Record<ParserDecisionSource, string> = {
  card: 'from the model\'s card',
  template: 'from its chat template',
  name: 'from its name',
  user: 'you picked',
};

export function sourceLabelOf(source: ParserDecisionSource): string {
  return SOURCE_LABELS[source];
}

const compiled = new Map<string, LinearPattern>();

function patternOf(source: string, ignoreCase: boolean): LinearPattern {
  const key = `${ignoreCase ? 'i' : 's'}:${source}`;
  let pattern = compiled.get(key);
  if (!pattern) {
    pattern = linearPattern(source, { ignoreCase });
    compiled.set(key, pattern);
  }
  return pattern;
}

const holds = (template: string, marker: TemplateMarker): boolean =>
  'contains' in marker ? template.includes(marker.contains) : patternOf(marker.matches, false).matcher(template).find();

const fitsTemplate = (row: ToolCallParser, template: string): boolean => row.template.length > 0 && row.template.every((marker) => holds(template, marker));

const fitsName = (row: ToolCallParser, model: string): boolean => row.names.some((name) => patternOf(name, true).matcher(model).find());

const parsersIn = (rows: readonly ToolCallParser[]): string[] => [...new Set(rows.map((row) => row.parser))];

const ambiguous = (model: string, rows: readonly ToolCallParser[], what: string): TemplateParserPick =>
  ({ problem: `${model}${what} fits more than one tool call parser (${parsersIn(rows).join(', ')}): pick one, or turn tool calling off` });

function oneOf(model: string, candidates: readonly ToolCallParser[]): TemplateParserPick | undefined {
  const parsers = parsersIn(candidates);
  if (parsers.length === 1) return { parser: parsers[0]!, from: 'template' };
  const named = candidates.filter((row) => fitsName(row, model));
  if (parsersIn(named).length === 1) return { parser: named[0]!.parser, from: 'template' };
  if (named.length > 1) return ambiguous(model, named, '\'s chat template');
  const generic = candidates.filter((row) => row.names.length === 0);
  if (parsersIn(generic).length === 1) return { parser: generic[0]!.parser, from: 'template' };
  return undefined;
}

export function parserFor(rows: readonly ToolCallParser[], chat: ChatTemplate, model: string): TemplateParserPick {
  if ('none' in chat) {
    const named = rows.filter((row) => fitsName(row, model));
    if (parsersIn(named).length === 1) return { parser: named[0]!.parser, from: 'name' };
    if (named.length > 1) return ambiguous(model, named, '\'s name');
    return { problem: `${model} has no chat template on Hugging Face, and its name fits no tool call parser Koala knows: pick a parser, or turn tool calling off` };
  }
  const candidates = rows.filter((row) => fitsTemplate(row, chat.template));
  if (candidates.length === 0) return { problem: `${model}'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off` };
  return oneOf(model, candidates) ?? ambiguous(model, candidates, '\'s chat template');
}

export function parserProblem(rows: readonly ToolCallParser[], picked: string): string | undefined {
  return rows.some((row) => row.parser === picked) ? undefined : `${picked} is not a tool call parser Koala knows`;
}

export function parserProblemForImage(imageParsers: readonly string[], image: string, picked: string): string | undefined {
  return imageParsers.includes(picked) ? undefined : `${picked} is not supported by ${image}`;
}

export interface ResolveToolCallParserInput {
  model: string;
  appType: ModelServerAppType;
  image: string;
  imageParsers: readonly string[];
  card: string | undefined;
  chat: ChatTemplate;
  hfRevision: string;
  checkedAt: string;
  cached: boolean;
}

export const choicesFrom = (rows: readonly ToolCallParser[]): ToolCallParserChoice[] =>
  rows.map(({ parser, label }) => ({ parser, label }));

export function resolveToolCallParser(input: ResolveToolCallParserInput): ParserPick {
  const { model, appType, image, imageParsers, card, chat, hfRevision, checkedAt, cached } = input;
  if (appType === 'radiance') {
    return {
      source: 'not-needed',
      reason: 'Radiance uses the model\'s own chat template for tool calling.',
      image,
      checkedAt,
      cached,
      availableParsers: [],
    };
  }
  const rows = parsersForImageNames(imageParsers);
  const availableParsers = choicesFrom(rows);
  const supported = new Set(imageParsers);
  const fromCard = card ? cardParsersIn(card, appType) : [];
  if (fromCard.length > 0) {
    const valid = fromCard.filter((name) => supported.has(name));
    const unsupported = fromCard.filter((name) => !supported.has(name));
    if (valid.length === 1) {
      return {
        parser: valid[0]!,
        source: 'card',
        sourceLabel: sourceLabelOf('card'),
        image,
        hfRevision,
        checkedAt,
        cached,
        availableParsers,
      };
    }
    if (valid.length > 1) {
      return {
        source: 'ask',
        problem: `${model}'s card names more than one supported tool call parser (${valid.join(', ')}): pick one, or turn tool calling off`,
        image,
        hfRevision,
        checkedAt,
        cached,
        availableParsers,
      };
    }
    return {
      source: 'ask',
      problem: `${model}'s card names tool call parser ${unsupported.join(', ')}, which ${image} does not support: pick a parser this image supports, or turn tool calling off`,
      unsupportedFromCard: unsupported,
      image,
      hfRevision,
      checkedAt,
      cached,
      availableParsers,
    };
  }
  const matched = parserFor(rows, chat, model);
  if ('parser' in matched) {
    return {
      parser: matched.parser,
      source: matched.from,
      sourceLabel: sourceLabelOf(matched.from),
      image,
      hfRevision,
      checkedAt,
      cached,
      availableParsers,
    };
  }
  return {
    source: 'ask',
    problem: matched.problem,
    image,
    hfRevision,
    checkedAt,
    cached,
    availableParsers,
  };
}

export function pickFromCached(entry: CachedModelToolParser, imageParsers: readonly string[], cached: boolean): ParserPick {
  const availableParsers = choicesFrom(parsersForImageNames(imageParsers));
  const { decision, image, hfRevision, checkedAt } = entry;
  if (decision.source === 'not-needed') {
    return { source: 'not-needed', reason: decision.reason, image, checkedAt, cached, availableParsers: [] };
  }
  if (decision.source === 'ask') {
    return {
      source: 'ask',
      problem: decision.problem,
      ...(decision.unsupportedFromCard ? { unsupportedFromCard: decision.unsupportedFromCard } : {}),
      image,
      hfRevision,
      checkedAt,
      cached,
      availableParsers,
    };
  }
  return {
    parser: decision.parser,
    source: decision.source,
    sourceLabel: sourceLabelOf(decision.source),
    image,
    hfRevision,
    checkedAt,
    cached,
    availableParsers,
  };
}

export function cachedDecisionOf(pick: ParserPick): CachedParserDecision {
  if (pick.source === 'not-needed') return { source: 'not-needed', reason: pick.reason };
  if (pick.source === 'ask') {
    return {
      source: 'ask',
      problem: pick.problem,
      ...(pick.unsupportedFromCard ? { unsupportedFromCard: pick.unsupportedFromCard } : {}),
    };
  }
  return { source: pick.source, parser: pick.parser };
}

export interface VllmToolCallingAsked {
  appType?: string | undefined;
  vllmModel?: string | undefined;
  vllmGpuVendor?: 'nvidia' | 'amd' | undefined;
  webTag?: string | undefined;
  vllmToolCallingEnabled?: boolean | undefined;
  vllmToolCallParser?: string | undefined;
  vllmHfToken?: string | undefined;
}

export type VllmToolCalling =
  | { vllmToolCallingEnabled: false }
  | { vllmToolCallingEnabled: true; vllmToolCallParser: string }
  | { problem: string };

export const TOOL_CALLING_FIELDS = ['vllmModel', 'vllmToolCallingEnabled', 'vllmToolCallParser', 'webTag', 'vllmGpuVendor'] as const;
