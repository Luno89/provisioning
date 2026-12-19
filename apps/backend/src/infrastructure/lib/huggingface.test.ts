import { describe, expect, it } from 'vitest';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { MINICPM5_2B, QWEN3_8_27B_IQR_V4, QWEN_IMAGE_2_1, radHeaderBytes, radianceModelsServing } from '../testing/rad-files.js';
import { getHfWeightBytes, getRadFiles, hfPipelineOf, radConfigOfFile, radFileBytes, searchRadianceModels, vllmSearchResults, type HfModelSearchResult } from './huggingface.js';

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

describe('the models Radiance serves, StillDeadcode\'s .rad files', () => {
  it('lists every StillDeadcode repository holding a .rad file, whatever it does, last updated first, with what it does and when, and no download count Hugging Face does not keep for them', async () => {
    huggingFace.use(...radianceModelsServing([MINICPM5_2B, QWEN3_8_27B_IQR_V4, QWEN_IMAGE_2_1]));
    expect(await searchRadianceModels('')).toEqual([
      { id: QWEN3_8_27B_IQR_V4.repo, likes: 1, tags: ['image-text-to-text'], pipeline: 'image-text-to-text', lastModified: '2026-12-14T17:03:21.000Z' },
      { id: QWEN_IMAGE_2_1.repo, likes: 1, tags: ['text-to-image'], pipeline: 'text-to-image', lastModified: '2026-12-10T08:40:00.000Z' },
      { id: MINICPM5_2B.repo, likes: 1, tags: ['text-generation'], pipeline: 'text-generation', lastModified: '2026-11-30T09:12:44.000Z' },
    ]);
  });

  it('narrows the list to what was typed', async () => {
    huggingFace.use(...radianceModelsServing([MINICPM5_2B, QWEN3_8_27B_IQR_V4, QWEN_IMAGE_2_1]));
    expect((await searchRadianceModels('minicpm')).map((found) => found.id)).toEqual([MINICPM5_2B.repo]);
  });

  it('names each .rad file of a repository with its size, and nothing else in it', async () => {
    huggingFace.use(...radianceModelsServing([QWEN3_8_27B_IQR_V4]));
    expect(await getRadFiles(QWEN3_8_27B_IQR_V4.repo)).toEqual([
      { file: 'qwen3.8-27b-iq2r-v4.rad', bytes: 11811160064 },
      { file: 'qwen3.8-27b-iq4r-v4.rad', bytes: 17179869184 },
    ]);
    expect(await radFileBytes(QWEN3_8_27B_IQR_V4.repo, 'qwen3.8-27b-iq4r-v4.rad')).toBe(17179869184);
  });

  it('says so when a repository has no .rad file, or not the one named', async () => {
    huggingFace.use(...radianceModelsServing([MINICPM5_2B]), treeOf({ 'config.json': 1, 'model.safetensors': 9 }));
    await expect(getRadFiles('org/model')).rejects.toThrow('org/model has no .rad file for Radiance to serve');
    await expect(radFileBytes(MINICPM5_2B.repo, 'minicpm5-2b-fp8.rad')).rejects.toThrow('StillDeadcode/minicpm5-2b-iq8r has no file minicpm5-2b-fp8.rad');
  });

  it('reads what a model does from Hugging Face, and says so when it names nothing', async () => {
    huggingFace.use(...radianceModelsServing([QWEN_IMAGE_2_1]), http.get('https://huggingface.co/api/models/org/untagged', () => HttpResponse.json({ id: 'org/untagged' })));
    expect(await hfPipelineOf(QWEN_IMAGE_2_1.repo)).toBe('text-to-image');
    await expect(hfPipelineOf('org/untagged')).rejects.toThrow('Hugging Face names no pipeline for org/untagged, so what it does is not known');
  });

  it('asks for the model named as typed, never a shorter name a # or ? in it would leave', async () => {
    const asked: string[] = [];
    huggingFace.use(
      http.get('https://huggingface.co/api/models/org/model', () => HttpResponse.json({ id: 'org/model', pipeline_tag: 'text-generation' })),
      http.get('https://huggingface.co/api/models/*', ({ request }) => {
        asked.push(new URL(request.url).pathname);
        return HttpResponse.json({ error: 'Repository not found' }, { status: 404 });
      }),
    );
    await expect(hfPipelineOf('org/model#2')).rejects.toThrow();
    await expect(hfPipelineOf('org/model?x')).rejects.toThrow();
    expect(asked).toEqual(['/api/models/org/model%232', '/api/models/org/model%3Fx']);
  });

  it('reads a .rad file in a folder by its own name, whatever it carries', async () => {
    const header = radHeaderBytes({ config: { num_hidden_layers: '7' } });
    huggingFace.use(http.get('https://huggingface.co/org/model/resolve/main/*', ({ request }) => {
      if (new URL(request.url).pathname !== '/org/model/resolve/main/half%20done/50%25%20%231.rad') return new HttpResponse(null, { status: 404 });
      const [, start = '0', end = '0'] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '') ?? [];
      return new HttpResponse(header.slice(Number(start), Math.min(Number(end), header.length - 1) + 1), { status: 206 });
    }));
    expect(await radConfigOfFile('org/model', 'half done/50% #1.rad')).toMatchObject({ config: { num_hidden_layers: 7 } });
  });

  it('reads a .rad file\'s config from its header alone, by range', async () => {
    huggingFace.use(...radianceModelsServing([MINICPM5_2B, QWEN3_8_27B_IQR_V4]));
    expect(await radConfigOfFile(MINICPM5_2B.repo, 'minicpm5-2b-iq8r.rad')).toMatchObject({ config: { num_hidden_layers: 42, max_position_embeddings: 131072 } });
    expect(await radConfigOfFile(QWEN3_8_27B_IQR_V4.repo, 'qwen3.8-27b-iq4r-v4.rad')).toMatchObject({ config: { text_config: { num_key_value_heads: 4 } } });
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
