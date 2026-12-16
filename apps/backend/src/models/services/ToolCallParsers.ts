import { createHash } from 'node:crypto';
import {
  defaultModelImageOf, modelImageOf, PINNED_IMAGE_TOOL_PARSERS, type ModelServerAppType,
} from '../../platform/index.js';
import type { ModelsStore } from '../store.js';
import { modelIdProblem } from '../lib/chat-templates.js';
import { parsersForImageNames } from '../lib/tool-call-parser-rules.js';
import {
  cachedDecisionOf, choicesFrom, parserProblemForImage, pickFromCached, resolveToolCallParser,
  TOOL_CALLING_FIELDS, type ParserPick, type ToolCallParser, type VllmToolCalling, type VllmToolCallingAsked,
} from '../lib/tool-call-parsers.js';
import type { ChatTemplates } from './ChatTemplates.js';

export interface ImageParserProbe {
  read(image: string, appType: ModelServerAppType): Promise<string[]>;
}

export interface ToolCallParsersDeps {
  store: Pick<ModelsStore, 'getImageToolParsers' | 'saveImageToolParsers' | 'getCachedModelToolParser' | 'saveCachedModelToolParser'>;
  templates: ChatTemplates;
  savedToken: (ownerId: string | undefined) => Promise<string | undefined>;
  probeImage?: ImageParserProbe | undefined;
  now?: (() => string) | undefined;
}

export interface ImageParserScope {
  appType?: ModelServerAppType | undefined;
  vendor?: 'nvidia' | 'amd' | undefined;
  image?: string | undefined;
  webTag?: string | undefined;
  tabbyImageTag?: string | undefined;
}

export interface PickParserAsked extends ImageParserScope {
  ownerId: string | undefined;
  token?: string | undefined;
  revision?: string | undefined;
  refresh?: boolean | undefined;
}

function targetOf(scope: ImageParserScope): { appType: ModelServerAppType; image: string } {
  const appType: ModelServerAppType = scope.appType ?? 'vllm';
  if (scope.image?.trim()) return { appType, image: scope.image.trim() };
  const resolved = modelImageOf({
    appType,
    vllmGpuVendor: scope.vendor,
    webTag: scope.webTag,
    tabbyImageTag: scope.tabbyImageTag,
  });
  return { appType, image: resolved ?? defaultModelImageOf(appType, scope.vendor) };
}

function tokenScopeOf(ownerId: string | undefined, token: string | undefined): { tokenScope: string; ownerId?: string | undefined } {
  if (!token) return { tokenScope: 'public' };
  const digest = createHash('sha256').update(token).digest('hex').slice(0, 16);
  return ownerId ? { tokenScope: `owner:${ownerId}:${digest}`, ownerId } : { tokenScope: `token:${digest}` };
}

function cacheKeyOf(model: string, ref: string, image: string, tokenScope: string): string {
  return createHash('sha256').update(JSON.stringify([model, ref, image, tokenScope])).digest('hex');
}

export class ToolCallParsers {
  private readonly now: () => string;

  constructor(private readonly deps: ToolCallParsersDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  private async parserNamesFor(appType: ModelServerAppType, image: string): Promise<string[]> {
    if (appType === 'radiance') return [];
    const cached = await this.deps.store.getImageToolParsers(image);
    if (cached) return cached.parsers;
    const pinned = PINNED_IMAGE_TOOL_PARSERS[image];
    if (pinned) {
      await this.deps.store.saveImageToolParsers({
        image,
        appType,
        parsers: [...pinned],
        source: 'pinned',
        discoveredAt: this.now(),
      });
      return [...pinned];
    }
    if (!this.deps.probeImage) {
      throw new Error(`Koala has no cached tool call parser list for ${image}, and cannot probe that image here`);
    }
    const probed = await this.deps.probeImage.read(image, appType);
    await this.deps.store.saveImageToolParsers({
      image,
      appType,
      parsers: probed,
      source: 'probed',
      discoveredAt: this.now(),
    });
    return probed;
  }

  async list(scope: ImageParserScope = {}): Promise<ToolCallParser[]> {
    const { appType, image } = targetOf(scope);
    return parsersForImageNames(await this.parserNamesFor(appType, image));
  }

  async pick(model: string, asking: PickParserAsked): Promise<ParserPick> {
    const { appType, image } = targetOf(asking);
    const imageParsers = await this.parserNamesFor(appType, image);
    const availableParsers = choicesFrom(parsersForImageNames(imageParsers));
    if (appType === 'radiance') {
      return resolveToolCallParser({
        model: model.trim(),
        appType,
        image,
        imageParsers: [],
        card: undefined,
        chat: { none: true },
        hfRevision: asking.revision?.trim() || 'main',
        checkedAt: this.now(),
        cached: false,
      });
    }
    const problem = modelIdProblem(model);
    if (problem) return { source: 'ask', problem, image, availableParsers };

    const ref = asking.revision?.trim() || 'main';
    const token = asking.token?.trim() || await this.deps.savedToken(asking.ownerId);
    const scoped = tokenScopeOf(asking.ownerId, token);
    const cacheId = cacheKeyOf(model.trim(), ref, image, scoped.tokenScope);

    if (!asking.refresh) {
      const hit = await this.deps.store.getCachedModelToolParser(cacheId);
      if (hit) return pickFromCached(hit, imageParsers, true);
    }

    const read = await this.deps.templates.readSources(model.trim(), { revision: ref, token });
    if ('problem' in read) return { source: 'ask', problem: read.problem, image, availableParsers };

    const checkedAt = this.now();
    const resolved = resolveToolCallParser({
      model: model.trim(),
      appType,
      image,
      imageParsers,
      card: read.card,
      chat: read.chat,
      hfRevision: read.hfRevision,
      checkedAt,
      cached: false,
    });
    await this.deps.store.saveCachedModelToolParser({
      id: cacheId,
      model: model.trim(),
      ref,
      hfRevision: read.hfRevision,
      image,
      appType,
      tokenScope: scoped.tokenScope,
      ...(scoped.ownerId ? { ownerId: scoped.ownerId } : {}),
      decision: cachedDecisionOf(resolved),
      checkedAt,
    });
    return resolved;
  }

  async decide(app: VllmToolCallingAsked, { newApp, ownerId }: { newApp: boolean; ownerId: string | undefined }): Promise<VllmToolCalling> {
    const enabled = app.vllmToolCallingEnabled ?? newApp;
    if (!enabled) return { vllmToolCallingEnabled: false };
    const { image } = targetOf({ appType: 'vllm', vendor: app.vllmGpuVendor, webTag: app.webTag });
    const picked = app.vllmToolCallParser || undefined;
    if (picked !== undefined) {
      const imageParsers = await this.parserNamesFor('vllm', image);
      const problem = parserProblemForImage(imageParsers, image, picked);
      return problem ? { problem } : { vllmToolCallingEnabled: true, vllmToolCallParser: picked };
    }
    const chosen = await this.pick(app.vllmModel ?? '', {
      ownerId,
      token: app.vllmHfToken,
      appType: 'vllm',
      vendor: app.vllmGpuVendor,
      webTag: app.webTag,
    });
    if (chosen.source === 'ask') return { problem: chosen.problem };
    if (chosen.source === 'not-needed') return { vllmToolCallingEnabled: false };
    return { vllmToolCallingEnabled: true, vllmToolCallParser: chosen.parser };
  }

  async change(current: VllmToolCallingAsked & { appType?: string | undefined }, patch: VllmToolCallingAsked, { ownerId }: { ownerId: string | undefined }): Promise<VllmToolCalling | undefined> {
    if (current.appType !== 'vllm' || !TOOL_CALLING_FIELDS.some((field) => field in patch)) return undefined;
    return this.decide({ ...current, ...patch }, { newApp: false, ownerId });
  }
}
