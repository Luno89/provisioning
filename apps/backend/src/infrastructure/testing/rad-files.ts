import { http, HttpResponse } from '@koala/engine-core/testing/http';
import { ANY_PAGE } from './hugging-face-models.js';

const HEADER_BYTES = 248;
const KV_BYTES = 24;
const STRING = 2;
const INT = 1;

export interface RadHeaderAsked {
  magic?: string;
  version?: number;
  config: Readonly<Record<string, string>>;
  counts?: Readonly<Record<string, number>>;
  metaFirst?: boolean;
}

export function radHeaderBytes(asked: RadHeaderAsked): Uint8Array {
  const strings: number[] = [0];
  const offsets = new Map<string, number>([['', 0]]);
  const offsetOf = (text: string): number => {
    const known = offsets.get(text);
    if (known !== undefined) return known;
    const at = strings.length;
    strings.push(...Buffer.from(text, 'utf8'), 0);
    offsets.set(text, at);
    return at;
  };
  const entries = [
    ...Object.entries(asked.counts ?? {}).map(([key, value]) => ({ key: offsetOf(key), type: INT, value: BigInt(value) })),
    ...Object.entries(asked.config).map(([key, value]) => ({ key: offsetOf(key), type: STRING, value: BigInt(offsetOf(value)) })),
  ];
  const metaBytes = entries.length * KV_BYTES;
  const stringBytes = strings.length;
  const metaOff = asked.metaFirst ? HEADER_BYTES : Math.ceil((HEADER_BYTES + stringBytes) / 8) * 8;
  const strOff = asked.metaFirst ? HEADER_BYTES + metaBytes : HEADER_BYTES;
  const file = Buffer.alloc(Math.max(metaOff + metaBytes, strOff + stringBytes));
  file.write(asked.magic ?? 'RAD1', 0, 'latin1');
  file.writeUInt32LE(asked.version ?? 2, 4);
  file.writeBigUInt64LE(BigInt(file.length), 8);
  file.writeBigUInt64LE(BigInt(strOff), 56);
  file.writeBigUInt64LE(BigInt(stringBytes), 64);
  file.writeBigUInt64LE(BigInt(metaOff), 72);
  file.writeBigUInt64LE(BigInt(entries.length), 80);
  Buffer.from(strings).copy(file, strOff);
  entries.forEach((entry, i) => {
    const at = metaOff + i * KV_BYTES;
    file.writeBigUInt64LE(BigInt(entry.key), at);
    file.writeUInt32LE(entry.type, at + 8);
    file.writeBigInt64LE(entry.value, at + 16);
  });
  return new Uint8Array(file);
}

export interface RadModel {
  repo: string;
  pipeline: string;
  lastModified: string;
  files: readonly { path: string; size: number }[];
  headers: Readonly<Record<string, Uint8Array>>;
}

export const MINICPM5_2B_CONFIG: Readonly<Record<string, string>> = {
  _name_or_path: 'openbmb/MiniCPM5-2B',
  architectures: 'LlamaForCausalLM',
  eos_token_id: '1 130073',
  hidden_size: '2048',
  max_position_embeddings: '131072',
  model_type: 'llama',
  num_attention_heads: '16',
  num_hidden_layers: '42',
  num_key_value_heads: '2',
  head_dim: '128',
  rms_norm_eps: '9.9999999999999995e-07',
  tie_word_embeddings: '0',
  vocab_size: '130560',
  'generation.top_p': '0.94999999999999996',
  'draft.architectures': 'Qwen3DSparkModel',
  'draft.layer_types': 'full_attention full_attention full_attention full_attention full_attention',
  'draft.num_hidden_layers': '5',
  'draft.num_key_value_heads': '2',
  'draft.max_position_embeddings': '131072',
};

export const MINICPM5_2B: RadModel = {
  repo: 'StillDeadcode/minicpm5-2b-iq8r',
  pipeline: 'text-generation',
  lastModified: '2026-11-30T09:12:44.000Z',
  files: [
    { path: '.gitattributes', size: 1570 },
    { path: 'README.md', size: 2048 },
    { path: 'minicpm5-2b-iq8r.rad', size: 3267162112 },
    { path: 'minicpm5-2b-iq8r.recipe', size: 712 },
  ],
  headers: {
    'minicpm5-2b-iq8r.rad': radHeaderBytes({ config: MINICPM5_2B_CONFIG, counts: { n_layers: 42, n_head_kv: 2, n_ctx_train: 131072 } }),
  },
};

export const QWEN3_8_27B_HYBRID_CONFIG: Readonly<Record<string, string>> = {
  architectures: 'Qwen3_5ForConditionalGeneration',
  model_type: 'qwen3_5',
  'text_config.head_dim': '256',
  'text_config.hidden_size': '5120',
  'text_config.layer_types': Array.from({ length: 64 }, (_, i) => ((i + 1) % 4 === 0 ? 'full_attention' : 'linear_attention')).join(' '),
  'text_config.max_position_embeddings': '262144',
  'text_config.num_attention_heads': '24',
  'text_config.num_hidden_layers': '64',
  'text_config.num_key_value_heads': '4',
  'text_config.rope_parameters.mrope_section': '11 11 10',
};

export const QWEN3_8_27B_IQR_V4: RadModel = {
  repo: 'StillDeadcode/qwen3.8-27b-iqr-v4',
  pipeline: 'image-text-to-text',
  lastModified: '2026-12-14T17:03:21.000Z',
  files: [
    { path: 'README.md', size: 4096 },
    { path: 'qwen3.8-27b-iq2r-v4.rad', size: 11811160064 },
    { path: 'qwen3.8-27b-iq2r-v4.recipe', size: 801 },
    { path: 'qwen3.8-27b-iq4r-v4.rad', size: 17179869184 },
    { path: 'qwen3.8-27b-iq4r-v4.recipe', size: 803 },
  ],
  headers: {
    'qwen3.8-27b-iq2r-v4.rad': radHeaderBytes({ config: QWEN3_8_27B_HYBRID_CONFIG }),
    'qwen3.8-27b-iq4r-v4.rad': radHeaderBytes({ config: QWEN3_8_27B_HYBRID_CONFIG, metaFirst: true }),
  },
};

export const QWEN_IMAGE_2_1: RadModel = {
  repo: 'StillDeadcode/radiance-qwen-image-2.1-fp8',
  pipeline: 'text-to-image',
  lastModified: '2026-12-10T08:40:00.000Z',
  files: [{ path: 'qwen-image-2.1-fp8.rad', size: 21474836480 }],
  headers: {
    'qwen-image-2.1-fp8.rad': radHeaderBytes({ config: { 'pipeline._class_name': 'QwenImage21Pipeline', architectures: 'Qwen3VLForConditionalGeneration' } }),
  },
};

export const FORMAT_1_MODEL: RadModel = {
  repo: 'StillDeadcode/old-format-iq8r',
  pipeline: 'text-generation',
  lastModified: '2026-09-01T12:00:00.000Z',
  files: [{ path: 'old-format-iq8r.rad', size: 4294967296 }],
  headers: { 'old-format-iq8r.rad': radHeaderBytes({ version: 1, config: MINICPM5_2B_CONFIG }) },
};

export const RADIANCE_VECTORS = {
  repo: 'StillDeadcode/radiance-vectors',
  files: [{ path: 'README.md', size: 900 }, { path: 'qwen3.8-27b-honesty.gguf', size: 2097152 }],
};


const rangeOf = (header: string | null, length: number): { start: number; end: number } | undefined => {
  const asked = header?.match(/^bytes=(\d+)-(\d+)$/);
  if (!asked) return undefined;
  return { start: Number(asked[1]), end: Math.min(Number(asked[2]), length - 1) };
};

export function radianceModelsServing(models: readonly RadModel[], seen: string[] = []): ReturnType<typeof http.get>[] {
  const listed = [...models.map((model) => ({ id: model.repo, downloads: 0, likes: 1, lastModified: model.lastModified, pipeline_tag: model.pipeline, tags: [model.pipeline], siblings: model.files.map((file) => ({ rfilename: file.path })) })),
    { id: RADIANCE_VECTORS.repo, downloads: 0, likes: 0, lastModified: '2026-12-16T10:00:00.000Z', tags: [], siblings: RADIANCE_VECTORS.files.map((file) => ({ rfilename: file.path })) }];
  return [
    http.get('https://huggingface.co/api/models', ({ request }) => {
      const url = new URL(request.url);
      seen.push(url.search);
      if (url.searchParams.get('author') !== 'StillDeadcode') return HttpResponse.json([], { headers: ANY_PAGE });
      const search = url.searchParams.get('search')?.toLowerCase();
      const found = listed.filter((model) => !search || model.id.toLowerCase().includes(search));
      const newestFirst = url.searchParams.get('sort') === 'lastModified' && url.searchParams.get('direction') === '-1';
      return HttpResponse.json(newestFirst ? found.sort((a, b) => b.lastModified.localeCompare(a.lastModified)) : found, { headers: ANY_PAGE });
    }),
    ...models.flatMap((model) => [
      http.get(`https://huggingface.co/api/models/${model.repo}`, () => HttpResponse.json({ id: model.repo, pipeline_tag: model.pipeline, downloads: 0, likes: 1, lastModified: model.lastModified, tags: [model.pipeline] }, { headers: ANY_PAGE })),
      http.get(`https://huggingface.co/api/models/${model.repo}/tree/:revision`, () =>
        HttpResponse.json(model.files.map((file) => ({ type: 'file', ...file })), { headers: ANY_PAGE })),
      ...Object.entries(model.headers).map(([file, bytes]) => http.get(`https://huggingface.co/${model.repo}/resolve/:revision/${file}`, ({ request }) => {
        const range = rangeOf(request.headers.get('range'), bytes.length);
        if (!range) return new HttpResponse('Koala reads only a .rad file\'s header, by range', { status: 416 });
        return new HttpResponse(bytes.slice(range.start, range.end + 1), { status: 206, headers: { ...ANY_PAGE, 'content-range': `bytes ${range.start}-${range.end}/${bytes.length}` } });
      })),
    ]),
  ];
}
