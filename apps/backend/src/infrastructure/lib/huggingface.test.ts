import { describe, expect, it } from 'vitest';
import { vllmSearchResults, type HfModelSearchResult } from './huggingface.js';

const model = (id: string, downloads: number, tags: string[] = []): HfModelSearchResult => ({ id, downloads, likes: 0, tags });

describe('the models vLLM can serve, found by a search', () => {
  it('takes text models and models that read images too, most downloaded first, each once', () => {
    const text = [model('Qwen/Qwen3-8B', 900), model('both/one', 50)];
    const images = [model('RedHatAI/Qwen3.8-27B-MXFP4', 3313, ['image-text-to-text']), model('both/one', 50)];
    expect(vllmSearchResults([text, images], undefined, 20).map((found) => found.id)).toEqual(['RedHatAI/Qwen3.8-27B-MXFP4', 'Qwen/Qwen3-8B', 'both/one']);
  });

  it('puts the model whose full name was typed first, whatever its tags, and keeps to the limit', () => {
    const exact = model('amd/Qwen4-35B-A3B-Quark-MXFP4', 12, ['image-text-to-text']);
    const text = [model('a/one', 900), model('b/two', 800), model('amd/Qwen4-35B-A3B-Quark-MXFP4', 12)];
    expect(vllmSearchResults([text], exact, 2).map((found) => found.id)).toEqual(['amd/Qwen4-35B-A3B-Quark-MXFP4', 'a/one']);
  });
});
