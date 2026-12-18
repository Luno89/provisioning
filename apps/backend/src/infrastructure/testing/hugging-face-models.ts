import { readFileSync } from 'node:fs';
import { http, HttpResponse } from '@koala/engine-core/testing/http';
import type { JsonRecord } from '../../platform/lib/json-shapes.js';

export interface ServedModel {
  repo: string;
  config: JsonRecord;
  files: readonly { path: string; size: number }[];
}

const configNamed = (name: string): JsonRecord =>
  JSON.parse(readFileSync(new URL(`./model-configs/${name}.json`, import.meta.url), 'utf8')) as JsonRecord;

export const QWEN3_8_27B_MXFP4: ServedModel = {
  repo: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4',
  config: configNamed('amd__Qwen3.8-27B-Quark-AWQ-MXFP4'),
  files: [
    { path: 'config.json', size: 10800 },
    { path: 'chat_template.jinja', size: 8952 },
    { path: 'model.safetensors', size: 19798196184 },
    { path: 'tokenizer.json', size: 12809320 },
  ],
};

export const LLAMA_3_2_3B_INSTRUCT: ServedModel = {
  repo: 'meta-llama/Llama-3.2-3B-Instruct',
  config: configNamed('meta-llama__Llama-3.2-3B-Instruct'),
  files: [
    { path: 'config.json', size: 878 },
    { path: 'model-00001-of-00002.safetensors', size: 4965799096 },
    { path: 'model-00002-of-00002.safetensors', size: 1459729952 },
    { path: 'original/consolidated.00.pth', size: 6425585114 },
    { path: 'tokenizer.json', size: 9085657 },
  ],
};

export const servedAs = (model: ServedModel, repo: string): ServedModel => ({ ...model, repo });

export const ANY_PAGE = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, range', 'access-control-allow-methods': 'GET' };

export function huggingFaceServing(...models: ServedModel[]): ReturnType<typeof http.get>[] {
  return [
    http.options('https://huggingface.co/*', () => new HttpResponse(null, { status: 204, headers: ANY_PAGE })),
    ...models.flatMap((model) => [
      http.get(`https://huggingface.co/api/models/${model.repo}/tree/:revision`, () =>
        HttpResponse.json(model.files.map((file) => ({ type: 'file', ...file })), { headers: ANY_PAGE })),
      http.get(`https://huggingface.co/${model.repo}/raw/:revision/config.json`, () => HttpResponse.json(model.config, { headers: ANY_PAGE })),
    ]),
  ];
}
