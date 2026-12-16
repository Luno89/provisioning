import { describe, expect, it } from 'vitest';
import type { ModelThinkingProfile } from '../../engine/index.js';
import type { ModelEndpointMetadata } from '../../platform/index.js';
import type { ModelsStore } from '../store.js';
import type { CachedModelToolParser, ImageToolParsers } from '../lib/tool-call-parsers.js';

const endpoint = (id: string, extra: Partial<ModelEndpointMetadata> = {}): ModelEndpointMetadata => ({
  id,
  ownerId: 'owner-1',
  name: `endpoint ${id}`,
  baseUrl: `http://${id}.example/v1`,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...extra,
});

const profile = (modelId: string, extra: Partial<ModelThinkingProfile> = {}): ModelThinkingProfile => ({
  modelId,
  successSamples: 4,
  failureSamples: 2,
  avgSuccessEntropy: 1.5,
  avgFailureEntropy: 2.5,
  avgSuccessRepetition: 0.1,
  avgFailureRepetition: 0.4,
  avgSuccessThoughtLength: 300,
  avgFailureThoughtLength: 900,
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...extra,
});

const imageParsers = (image: string, extra: Partial<ImageToolParsers> = {}): ImageToolParsers => ({
  image,
  appType: 'vllm',
  parsers: ['hermes', 'mistral'],
  source: 'pinned',
  discoveredAt: '2026-12-16T00:00:00.000Z',
  ...extra,
});

const cachedPick = (id: string, extra: Partial<CachedModelToolParser> = {}): CachedModelToolParser => ({
  id,
  model: 'Qwen/Qwen3-8B',
  ref: 'main',
  hfRevision: 'abc123',
  image: 'vllm/vllm-openai:v0.32.0@sha256:1',
  appType: 'vllm',
  tokenScope: 'public',
  decision: { source: 'card', parser: 'hermes' },
  checkedAt: '2026-12-16T00:00:00.000Z',
  ...extra,
});

export function modelsStoreContract(make: () => Promise<ModelsStore>): void {
  describe('the tool call parsers per server image', () => {
    it('has none before any is saved, keeps each keyed by image ref, replaces on save, and forgets on delete', async () => {
      const store = await make();
      expect(await store.listImageToolParsers()).toEqual([]);
      expect(await store.getImageToolParsers('vllm/vllm-openai:v0.32.0')).toBeUndefined();
      await store.saveImageToolParsers(imageParsers('vllm/vllm-openai:v0.32.0'));
      await store.saveImageToolParsers(imageParsers('ghcr.io/theroyallab/tabbyapi:v1', { appType: 'tabbyapi', parsers: ['mistral'], source: 'probed' }));
      expect((await store.listImageToolParsers()).map((row) => row.image)).toEqual(['ghcr.io/theroyallab/tabbyapi:v1', 'vllm/vllm-openai:v0.32.0']);
      expect(await store.getImageToolParsers('vllm/vllm-openai:v0.32.0')).toEqual(imageParsers('vllm/vllm-openai:v0.32.0'));
      await store.saveImageToolParsers(imageParsers('vllm/vllm-openai:v0.32.0', { parsers: ['hermes'] }));
      expect((await store.getImageToolParsers('vllm/vllm-openai:v0.32.0'))?.parsers).toEqual(['hermes']);
      await store.deleteImageToolParsers('vllm/vllm-openai:v0.32.0');
      await store.deleteImageToolParsers('never');
      expect((await store.listImageToolParsers()).map((row) => row.image)).toEqual(['ghcr.io/theroyallab/tabbyapi:v1']);
    });

    it('hands back a copy, so mutating what was read changes nothing stored', async () => {
      const store = await make();
      await store.saveImageToolParsers(imageParsers('vllm/vllm-openai:v0.32.0'));
      const read = await store.getImageToolParsers('vllm/vllm-openai:v0.32.0');
      read!.parsers.push('mutated');
      expect((await store.getImageToolParsers('vllm/vllm-openai:v0.32.0'))?.parsers).toEqual(['hermes', 'mistral']);
    });
  });

  describe('the cached model tool parser lookups', () => {
    it('keeps each lookup by cache key, replaces on refresh, and deletes when forgotten', async () => {
      const store = await make();
      expect(await store.getCachedModelToolParser('k1')).toBeUndefined();
      await store.saveCachedModelToolParser(cachedPick('k1'));
      await store.saveCachedModelToolParser(cachedPick('k2', { ownerId: 'ann', tokenScope: 'owner:ann:abc', decision: { source: 'ask', problem: 'unsupported', unsupportedFromCard: ['foo'] } }));
      expect(await store.getCachedModelToolParser('k1')).toEqual(cachedPick('k1'));
      expect(await store.getCachedModelToolParser('k2')).toEqual(cachedPick('k2', { ownerId: 'ann', tokenScope: 'owner:ann:abc', decision: { source: 'ask', problem: 'unsupported', unsupportedFromCard: ['foo'] } }));
      await store.saveCachedModelToolParser(cachedPick('k1', { hfRevision: 'def456', decision: { source: 'template', parser: 'qwen3_coder' } }));
      expect(await store.getCachedModelToolParser('k1')).toEqual(cachedPick('k1', { hfRevision: 'def456', decision: { source: 'template', parser: 'qwen3_coder' } }));
      await store.deleteCachedModelToolParser('k1');
      expect(await store.getCachedModelToolParser('k1')).toBeUndefined();
    });

    it('hands back a copy of cached decisions', async () => {
      const store = await make();
      await store.saveCachedModelToolParser(cachedPick('k1', { decision: { source: 'ask', problem: 'no', unsupportedFromCard: ['foo'] } }));
      const read = await store.getCachedModelToolParser('k1');
      if (read?.decision.source === 'ask') read.decision.unsupportedFromCard?.push('bar');
      expect(await store.getCachedModelToolParser('k1')).toEqual(cachedPick('k1', { decision: { source: 'ask', problem: 'no', unsupportedFromCard: ['foo'] } }));
    });
  });

  describe('the model endpoints', () => {
    it('keeps an endpoint as it was saved, replaces it whole when saved again, and forgets it when deleted', async () => {
      const store = await make();
      const full = endpoint('e1', { model: 'qwen', apiKeyEnc: 'sealed', isMesh: true, contextTokens: 32000, pricing: { promptPerMTok: 0.5, completionPerMTok: 1.5 }, intelligence: 42, lastCheckedAt: '2026-10-02T00:00:00.000Z', lastError: 'down' });
      await store.saveModelEndpoint(full);
      await store.saveModelEndpoint(endpoint('e2'));
      expect(await store.getModelEndpoints()).toEqual([full, endpoint('e2')]);
      await store.saveModelEndpoint(endpoint('e1', { name: 'renamed' }));
      const replaced = (await store.getModelEndpoints()).find((stored) => stored.id === 'e1');
      expect(replaced).toEqual(endpoint('e1', { name: 'renamed' }));
      expect(replaced).not.toHaveProperty('apiKeyEnc');
      await store.deleteModelEndpoint('e1');
      expect((await store.getModelEndpoints()).map((stored) => stored.id)).toEqual(['e2']);
    });

    it('has none to list before any is saved, and deleting one it does not have changes nothing', async () => {
      const store = await make();
      expect(await store.getModelEndpoints()).toEqual([]);
      await store.saveModelEndpoint(endpoint('e1'));
      await store.deleteModelEndpoint('never');
      expect((await store.getModelEndpoints()).map((stored) => stored.id)).toEqual(['e1']);
    });

    it('hands back a copy, so changing what it read changes nothing stored', async () => {
      const store = await make();
      await store.saveModelEndpoint(endpoint('e1', { pricing: { promptPerMTok: 1, completionPerMTok: 2 } }));
      const [read] = await store.getModelEndpoints();
      read!.name = 'changed';
      read!.pricing!.promptPerMTok = 99;
      const [again] = await store.getModelEndpoints();
      expect(again?.name).toBe('endpoint e1');
      expect(again?.pricing?.promptPerMTok).toBe(1);
    });
  });

  describe('what is known of how a model thinks', () => {
    it('has no profile for a model it never saw', async () => {
      const store = await make();
      expect(await store.getModelThinkingProfile?.('unknown')).toBeNull();
    });

    it('keeps a profile for each model and replaces a model\'s when saved again', async () => {
      const store = await make();
      await store.saveModelThinkingProfile?.(profile('m1'));
      await store.saveModelThinkingProfile?.(profile('m2', { successSamples: 9 }));
      expect(await store.getModelThinkingProfile?.('m1')).toEqual(profile('m1'));
      expect((await store.getModelThinkingProfile?.('m2'))?.successSamples).toBe(9);
      await store.saveModelThinkingProfile?.(profile('m1', { successSamples: 5, updatedAt: '2026-10-09T00:00:00.000Z' }));
      expect(await store.getModelThinkingProfile?.('m1')).toEqual(profile('m1', { successSamples: 5, updatedAt: '2026-10-09T00:00:00.000Z' }));
      expect((await store.getModelThinkingProfile?.('m2'))?.successSamples).toBe(9);
    });

    it('hands back a copy of a profile', async () => {
      const store = await make();
      await store.saveModelThinkingProfile?.(profile('m1'));
      const read = await store.getModelThinkingProfile?.('m1');
      read!.successSamples = 100;
      expect((await store.getModelThinkingProfile?.('m1'))?.successSamples).toBe(4);
    });
  });
}
