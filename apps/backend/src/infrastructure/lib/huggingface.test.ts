import { describe, expect, it } from 'vitest';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { getHfWeightBytes, vllmSearchResults, type HfModelSearchResult } from './huggingface.js';

const huggingFace = interceptHttp();
const treeOf = (files: Record<string, number>) => http.get('https://huggingface.co/api/models/org/model/tree/:revision', () =>
  HttpResponse.json(Object.entries(files).map(([path, size]) => ({ type: 'file', path, size }))));

describe('the bytes of a model\'s weights', () => {
  it('counts the safetensors a server loads, never the tokenizer or a second copy in another format', async () => {
    huggingFace.use(treeOf({ 'model-1.safetensors': 300, 'model-2.safetensors': 100, 'original/consolidated.pth': 400, 'pytorch_model.bin': 400, 'tokenizer.json': 9 }));
    expect(await getHfWeightBytes('org/model', undefined)).toBe(400);
  });

  it('counts .bin weights when the model has no safetensors', async () => {
    huggingFace.use(treeOf({ 'pytorch_model.bin': 250, 'config.json': 1 }));
    expect(await getHfWeightBytes('org/model', 'v2')).toBe(250);
  });

  it('says so when the model has no weights it can count', async () => {
    huggingFace.use(treeOf({ 'model.gguf': 250, 'config.json': 1 }));
    await expect(getHfWeightBytes('org/model', 'v2')).rejects.toThrow('org/model@v2 has no .safetensors or .bin weights');
  });
});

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
