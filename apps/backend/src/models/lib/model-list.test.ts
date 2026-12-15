import { describe, expect, it } from 'vitest';
import { listedModels, pricingOf } from './model-list.js';

describe('what a gateway charges', () => {
  it('turns per-token prices into dollars per million tokens', () => {
    expect(pricingOf({ id: 'm', pricing: { prompt: '0.000003', completion: '0.000015' } })).toEqual({ promptPerMTok: 3, completionPerMTok: 15 });
    expect(pricingOf({ id: 'm', pricing: { prompt: '0', completion: '0' } })).toEqual({ promptPerMTok: 0, completionPerMTok: 0 });
  });

  it('shows nothing for a price it cannot say, rather than free', () => {
    expect(pricingOf({ id: 'm' })).toBeUndefined();
    expect(pricingOf({ id: 'm', pricing: { prompt: '0.000001' } })).toBeUndefined();
    expect(pricingOf({ id: 'm', pricing: { prompt: '-1', completion: '-1' } })).toBeUndefined();
    expect(pricingOf({ id: 'm', pricing: { prompt: 'varies', completion: '0.1' } })).toBeUndefined();
  });
});

describe('the models a server lists', () => {
  it('reads an OpenAI-style list under data, with names, windows and prices', () => {
    expect(listedModels({ object: 'list', data: [{ id: 'qwen3', object: 'model' }, { id: 'big', name: 'Big', context_length: 131072, pricing: { prompt: '0.000001', completion: '0.000002' } }] })).toEqual([
      { id: 'qwen3', label: 'qwen3' },
      { id: 'big', label: 'Big', contextTokens: 131072, pricing: { promptPerMTok: 1, completionPerMTok: 2 } },
    ]);
  });

  it('reads a list under models, skipping entries with no id', () => {
    expect(listedModels({ models: [{ id: 'only' }, { name: 'no id' }] })).toEqual([{ id: 'only', label: 'only' }]);
    expect(listedModels({})).toEqual([]);
  });
});
