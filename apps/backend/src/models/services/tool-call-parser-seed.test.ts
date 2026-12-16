import { describe, expect, it } from 'vitest';
import { PINNED_MODEL_IMAGES, RADIANCE_IMAGE, TABBYAPI_IMAGE, VLLM_IMAGE, VLLM_ROCM_IMAGE } from '../../platform/index.js';
import { MemoryModelsStore } from '../testing/memory-store.js';
import { seedToolCallParsers } from './tool-call-parser-seed.js';

describe('seeding pinned server images\' tool call parsers', () => {
  it('writes every pinned server image once, writes nothing on a second run, and preserves probed custom images', async () => {
    const store = new MemoryModelsStore();
    await store.saveImageToolParsers({
      image: 'vllm/vllm-openai:v0.8.0',
      appType: 'vllm',
      parsers: ['hermes', 'mistral'],
      source: 'probed',
      discoveredAt: '2026-12-16T00:00:00.000Z',
    });

    expect(await seedToolCallParsers(store)).toBe(PINNED_MODEL_IMAGES.length);
    expect(await seedToolCallParsers(store)).toBe(0);

    const stored = await store.listImageToolParsers();
    expect(stored.map((entry) => entry.image)).toEqual(expect.arrayContaining([VLLM_IMAGE, VLLM_ROCM_IMAGE, TABBYAPI_IMAGE, RADIANCE_IMAGE, 'vllm/vllm-openai:v0.8.0']));
    expect((await store.getImageToolParsers(RADIANCE_IMAGE))?.parsers).toEqual([]);
    expect((await store.getImageToolParsers('vllm/vllm-openai:v0.8.0'))?.source).toBe('probed');
  });

  it('updates a pinned image whose parser list drifted and removes an obsolete pinned digest', async () => {
    const store = new MemoryModelsStore();
    await store.saveImageToolParsers({
      image: VLLM_IMAGE,
      appType: 'vllm',
      parsers: ['stale'],
      source: 'pinned',
      discoveredAt: '2026-12-15T00:00:00.000Z',
    });
    await store.saveImageToolParsers({
      image: 'vllm/vllm-openai:v0.1.0@sha256:old',
      appType: 'vllm',
      parsers: ['hermes'],
      source: 'pinned',
      discoveredAt: '2026-12-15T00:00:00.000Z',
    });

    expect(await seedToolCallParsers(store)).toBe(PINNED_MODEL_IMAGES.length + 1);
    expect(await store.getImageToolParsers('vllm/vllm-openai:v0.1.0@sha256:old')).toBeUndefined();
    expect((await store.getImageToolParsers(VLLM_IMAGE))?.parsers).toContain('hermes');
  });
});
