import { describe, expect, it } from 'vitest';
import { contextAskRefusal, largestContext, modelShapeOf, wholeModelFit, type ModelShape } from './context-fit.js';
import { LLAMA_3_2_3B_INSTRUCT, QWEN3_8_27B_MXFP4 } from '../testing/hugging-face-models.js';

const MiB = 1024 ** 2;
const R9700 = { model: 'AMD Radeon AI PRO R9700', memoryBytes: 32624 * MiB, count: 1 };
const QWEN_WEIGHTS = 19798196184;

const shapeOf = (config: Record<string, unknown>): ModelShape => {
  const shape = modelShapeOf(config, 'config.json');
  if ('problem' in shape) throw new Error(shape.problem);
  return shape;
};

describe('the largest context a model can serve on the GPUs it is given', () => {
  it('fits well under Qwen3.8 27B\'s own 262144 on the owner\'s R9700 with vLLM, where the full length ran out of GPU memory', () => {
    const fit = largestContext({ gpus: R9700, weightBytes: QWEN_WEIGHTS, shape: shapeOf(QWEN3_8_27B_MXFP4.config), settings: { server: 'vllm', gpuMemoryUtilization: 0.9 } });
    expect(fit).toEqual({
      fits: true,
      maxContext: 101376,
      reason: '99k tokens of context fit: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, vLLM may use 28.7 GiB (90%), and 18.4 GiB of weights and the 4.0 GiB vLLM keeps for itself leave 6.2 GiB for its 16-bit cache, 64 KiB a token.',
    });
  });

  it('counts only the layers that keep a cache per token: Qwen3.8\'s 48 linear-attention layers keep none', () => {
    expect(shapeOf(QWEN3_8_27B_MXFP4.config)).toEqual({ layers: 64, cachedLayers: 16, elementsPerTokenPerLayer: 2 * 4 * 256, cacheHeadsPerLayer: 4, maxContext: 262144 });
    expect(shapeOf(LLAMA_3_2_3B_INSTRUCT.config)).toEqual({ layers: 28, cachedLayers: 28, elementsPerTokenPerLayer: 2 * 8 * 128, cacheHeadsPerLayer: 8, maxContext: 131072 });
  });

  it('stops at the model\'s own maximum when the cache would hold more, and says so', () => {
    const fit = largestContext({ gpus: R9700, weightBytes: QWEN_WEIGHTS, shape: shapeOf(QWEN3_8_27B_MXFP4.config), settings: { server: 'tabbyapi', cacheMode: 'Q8' } });
    expect(fit).toEqual({
      fits: true,
      maxContext: 262144,
      reason: 'The model\'s own maximum, 256k tokens of context, fits: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, 18.4 GiB of weights and the 1.5 GiB TabbyAPI keeps for itself leave 11.9 GiB for its 8-bit cache, 32 KiB a token, room for 381k.',
    });
  });

  it('spreads the weights over every GPU it is given, each keeping the server\'s own share', () => {
    const two = { model: 'NVIDIA GeForce RTX 4080', memoryBytes: 16384 * MiB, count: 2 };
    const fit = largestContext({ gpus: two, weightBytes: QWEN_WEIGHTS, shape: shapeOf(QWEN3_8_27B_MXFP4.config), settings: { server: 'vllm', gpuMemoryUtilization: 0.9 } });
    expect(fit).toMatchObject({ fits: true, maxContext: 37 * 1024 });
    expect(fit.reason).toContain('on 2 × NVIDIA GeForce RTX 4080 with 16.0 GiB each, vLLM may use 28.8 GiB (90%)');
  });

  it('refuses a model whose weights alone do not fit, saying what they need against what there is', () => {
    const small = { model: 'NVIDIA GeForce RTX 4080', memoryBytes: 16384 * MiB, count: 1 };
    expect(largestContext({ gpus: small, weightBytes: QWEN_WEIGHTS, shape: shapeOf(QWEN3_8_27B_MXFP4.config), settings: { server: 'vllm', gpuMemoryUtilization: 0.9 } })).toEqual({
      fits: false,
      reason: 'The model does not fit: on 1 × NVIDIA GeForce RTX 4080 with 16.0 GiB, vLLM may use 14.4 GiB (90%), and 18.4 GiB of weights and the 4.0 GiB vLLM keeps for itself need 22.4 GiB. Pick a smaller quantisation of the model, or more GPUs.',
    });
  });

  it('refuses a model whose weights leave room for less than 1k tokens of context', () => {
    const tight = { model: 'NVIDIA GeForce RTX 3090', memoryBytes: 24576 * MiB, count: 1 };
    const weights = 24576 * MiB - 1.5 * 1024 ** 3 - 512 * 32768;
    expect(largestContext({ gpus: tight, weightBytes: weights, shape: shapeOf(QWEN3_8_27B_MXFP4.config), settings: { server: 'tabbyapi', cacheMode: 'Q8' } })).toEqual({
      fits: false,
      reason: 'The model does not fit: on 1 × NVIDIA GeForce RTX 3090 with 24.0 GiB, 22.5 GiB of weights and the 1.5 GiB TabbyAPI keeps for itself leave 16.0 MiB, room for 512 tokens of context at 32 KiB a token. Pick a smaller quantisation of the model, or more GPUs.',
    });
  });

  it('sizes the cache by what the server keeps: TabbyAPI\'s quantised cache, vLLM in the model\'s 16 bits or the float32 it was told', () => {
    const shape = shapeOf(LLAMA_3_2_3B_INSTRUCT.config);
    const card = { model: 'NVIDIA GeForce RTX 3090', memoryBytes: 24576 * MiB, count: 1 };
    const reasonAt = (settings: Parameters<typeof largestContext>[0]['settings']) =>
      largestContext({ gpus: card, weightBytes: 4 * 1024 ** 3, shape: { ...shape, maxContext: 1 << 30 }, settings }).reason;
    expect(reasonAt({ server: 'tabbyapi', cacheMode: 'FP16' })).toBe('169k tokens of context fit: on 1 × NVIDIA GeForce RTX 3090 with 24.0 GiB, 4.0 GiB of weights and the 1.5 GiB TabbyAPI keeps for itself leave 18.5 GiB for its 16-bit cache, 112 KiB a token.');
    expect(reasonAt({ server: 'tabbyapi', cacheMode: 'Q8' })).toMatch(/^338k tokens .* for its 8-bit cache, 56 KiB a token\.$/);
    expect(reasonAt({ server: 'tabbyapi', cacheMode: 'Q6' })).toMatch(/^451k tokens .* for its 6-bit cache, 42 KiB a token\.$/);
    expect(reasonAt({ server: 'tabbyapi', cacheMode: 'Q4' })).toMatch(/^676k tokens .* for its 4-bit cache, 28 KiB a token\.$/);
    expect(reasonAt({ server: 'vllm', gpuMemoryUtilization: 0.9 })).toMatch(/^124k tokens .* vLLM may use 21\.6 GiB \(90%\), .* for its 16-bit cache, 112 KiB a token\.$/);
    expect(reasonAt({ server: 'vllm', gpuMemoryUtilization: 0.9, dtype: 'float32' })).toMatch(/^62k tokens .* for its 32-bit cache, 224 KiB a token\.$/);
    expect(reasonAt({ server: 'vllm', gpuMemoryUtilization: 0.5 })).toMatch(/^36k tokens .* vLLM may use 12\.0 GiB \(50%\), /);
  });

  it('sizes Radiance\'s cache as Radiance lays it out, its 8-bit cache keeping a scale per token and head beside K and V, and says its own share is Koala\'s estimate', () => {
    const shape = { ...shapeOf(LLAMA_3_2_3B_INSTRUCT.config), maxContext: 1 << 30 };
    const fit = (kvCacheDtype: 'bf16' | 'i8') => largestContext({ gpus: R9700, weightBytes: 4 * 1024 ** 3, shape, settings: { server: 'radiance', kvCacheDtype } });
    expect(fit('bf16')).toEqual({
      fits: true,
      maxContext: 236 * 1024,
      reason: '236k tokens of context fit: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, 4.0 GiB of weights and the 2.0 GiB Radiance keeps for itself (Koala\'s estimate; Radiance has not been measured) leave 25.9 GiB for its 16-bit cache, 112 KiB a token.',
    });
    expect(fit('i8')).toMatchObject({ fits: true, maxContext: 465 * 1024 });
    expect(fit('i8').reason).toContain('for its 8-bit cache, 57 KiB a token.');
  });
});

describe('reading a model\'s shape from its config.json', () => {
  it('reads a multi-head latent attention model\'s compressed cache', () => {
    expect(modelShapeOf({ num_hidden_layers: 61, num_attention_heads: 128, kv_lora_rank: 512, qk_rope_head_dim: 64, max_position_embeddings: 163840 }, 'config.json'))
      .toEqual({ layers: 61, cachedLayers: 61, elementsPerTokenPerLayer: 576, cacheHeadsPerLayer: 1, maxContext: 163840 });
  });

  it('takes the attention heads as the cache heads, and the head size from the hidden size, as the model\'s own code does', () => {
    expect(modelShapeOf({ num_hidden_layers: 2, hidden_size: 64, num_attention_heads: 4, max_position_embeddings: 2048 }, 'config.json'))
      .toEqual({ layers: 2, cachedLayers: 2, elementsPerTokenPerLayer: 2 * 4 * 16, cacheHeadsPerLayer: 4, maxContext: 2048 });
  });

  it('says what it is missing instead of guessing', () => {
    expect(modelShapeOf({ hidden_size: 64, num_attention_heads: 4, max_position_embeddings: 2048 }, 'config.json')).toEqual({ problem: 'its config.json says neither num_hidden_layers nor layer_types' });
    expect(modelShapeOf({ num_hidden_layers: 2, hidden_size: 64, max_position_embeddings: 2048 }, 'config.json')).toEqual({ problem: 'its config.json says neither num_key_value_heads nor num_attention_heads' });
    expect(modelShapeOf({ num_hidden_layers: 2, num_attention_heads: 4, max_position_embeddings: 2048 }, 'config.json')).toEqual({ problem: 'its config.json says neither head_dim nor hidden_size' });
    expect(modelShapeOf({ num_hidden_layers: 2, hidden_size: 64, num_attention_heads: 4 }, 'config.json')).toEqual({ problem: 'its config.json says no max_position_embeddings' });
    expect(modelShapeOf({ layer_types: ['full_attention', 'hyena'], hidden_size: 64, num_attention_heads: 4, max_position_embeddings: 2048 }, 'config.json')).toEqual({ problem: 'its config.json names the layer type hyena, whose cache Koala does not know' });
  });

  it('names the file it read, a .rad file\'s header as much as a config.json', () => {
    expect(modelShapeOf({ num_hidden_layers: 2, hidden_size: 64, num_attention_heads: 4 }, 'minicpm5-2b-iq8r.rad header')).toEqual({ problem: 'its minicpm5-2b-iq8r.rad header says no max_position_embeddings' });
  });
});

describe('a model that does not chat, held only to fit its GPUs', () => {
  it('fits with what is left said, and no context to plan', () => {
    expect(wholeModelFit({ gpus: R9700, weightBytes: 20 * 1024 ** 3, server: 'radiance', does: 'text-to-image' })).toEqual({
      fits: true,
      noContext: true,
      reason: 'The model fits: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, 20.0 GiB of weights and the 2.0 GiB Radiance keeps for itself (Koala\'s estimate; Radiance has not been measured) leave 9.9 GiB. It does text-to-image, not chat, so it has no context to plan.',
    });
  });

  it('refuses a file larger than its GPUs hold, beside what Radiance keeps', () => {
    expect(wholeModelFit({ gpus: { ...R9700, count: 1 }, weightBytes: 30 * 1024 ** 3, server: 'radiance', does: 'text-to-video' })).toEqual({
      fits: false,
      reason: 'The model does not fit: on 1 × AMD Radeon AI PRO R9700 with 31.9 GiB, 30.0 GiB of weights and the 2.0 GiB Radiance keeps for itself (Koala\'s estimate; Radiance has not been measured) need 32.0 GiB. Pick a smaller quantisation of the model, or more GPUs.',
    });
  });
});

describe('a context the person asked for', () => {
  const fit = { fits: true as const, maxContext: 101376, reason: '99k tokens of context fit: on 1 × AMD Radeon AI PRO R9700 …' };

  it('is refused above what fits, with why', () => {
    expect(contextAskRefusal(fit, 262144)).toBe('You asked for 262144 tokens of context, and at most 101376 fit. 99k tokens of context fit: on 1 × AMD Radeon AI PRO R9700 …');
  });

  it('is kept at or below it', () => {
    expect(contextAskRefusal(fit, 101376)).toBeUndefined();
    expect(contextAskRefusal(fit, 8192)).toBeUndefined();
  });
});
