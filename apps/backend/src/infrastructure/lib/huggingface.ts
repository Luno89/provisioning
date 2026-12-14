import { type JsonRecord, listAt, recordAt } from '../../platform/lib/json-shapes.js';
import axios from 'axios';
import { thrownFor, type DependencyReporter } from '../../platform/lib/dependencies.js';

let reporter: DependencyReporter | undefined;

export function reportHuggingFaceTo(to: DependencyReporter): void {
  reporter = to;
}

async function fromHuggingFace<T>(url: string, options: { params?: Record<string, string>; headers?: Record<string, string> } = {}): Promise<{ data: T }> {
  try {
    const answer = await axios.get<T>(url, options);
    reporter?.answered('huggingface');
    return answer;
  } catch (err) {
    throw thrownFor(reporter, 'huggingface', err);
  }
}

export interface HfModelSearchResult {
  id: string;
  downloads: number;
  likes: number;
  tags: string[];
}

const countOf = (value: unknown): number => (typeof value === 'number' && value ? value : 0);

const positive = (value: unknown): number | undefined => (typeof value === 'number' && value ? value : undefined);

function modelFound(raw: unknown, tags: string[]): HfModelSearchResult {
  const m = recordAt(raw);
  return { id: String(m.id), downloads: countOf(m.downloads), likes: countOf(m.likes), tags };
}

export async function searchHfModels(
  query: string,
  options?: { pipelineTag?: string; limit?: number },
): Promise<HfModelSearchResult[]> {
  const params: Record<string, string> = {
    search: query,
    sort: 'downloads',
    direction: '-1',
    limit: String(options?.limit || 20),
  };
  if (options?.pipelineTag) params.filter = options.pipelineTag;
  const res = await fromHuggingFace<unknown>('https://huggingface.co/api/models', { params });
  return listAt(res.data).map((m) => modelFound(m, listAt(m, 'tags').map(String)));
}

export const VLLM_PIPELINES = ['text-generation', 'image-text-to-text'] as const;

const FULL_NAME = /^[\w.-]+\/[\w.-]+$/;

export function vllmSearchResults(byPipeline: readonly HfModelSearchResult[][], exact: HfModelSearchResult | undefined, limit: number): HfModelSearchResult[] {
  const seen = new Set<string>(exact ? [exact.id] : []);
  const found = byPipeline.flat().filter((model) => !seen.has(model.id) && seen.add(model.id)).sort((a, b) => b.downloads - a.downloads);
  return [...(exact ? [exact] : []), ...found].slice(0, limit);
}

async function modelNamed(repo: string): Promise<HfModelSearchResult | undefined> {
  try {
    const res = await fromHuggingFace<unknown>(`https://huggingface.co/api/models/${repo}`);
    return modelFound(res.data, listAt(res.data, 'tags').map(String));
  } catch (err) {
    if (recordAt(recordAt(err).response).status === 404) return undefined;
    throw err;
  }
}

export async function searchVllmModels(query: string, limit = 20): Promise<HfModelSearchResult[]> {
  const typed = query.trim();
  const [exact, ...byPipeline] = await Promise.all([
    FULL_NAME.test(typed) ? modelNamed(typed) : Promise.resolve(undefined),
    ...VLLM_PIPELINES.map((pipelineTag) => searchHfModels(typed, { pipelineTag, limit })),
  ]);
  return vllmSearchResults(byPipeline as HfModelSearchResult[][], exact as HfModelSearchResult | undefined, limit);
}

export async function getExl3ModelCollection(query?: string): Promise<HfModelSearchResult[]> {
  const res = await fromHuggingFace<unknown>('https://huggingface.co/api/collections/turboderp/exl3-models');
  const items = listAt(res.data, 'items').filter((i) => recordAt(i).repoType === 'model').map((i) => modelFound(i, []));
  const filtered = query
    ? items.filter((i) => i.id.toLowerCase().includes(query.toLowerCase()))
    : items;
  return filtered.sort((a, b) => b.downloads - a.downloads);
}

export async function getHfModelBranches(repo: string, token?: string): Promise<string[]> {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fromHuggingFace<unknown>(`https://huggingface.co/api/models/${repo}/refs`, { headers });
  const names = listAt(res.data, 'branches').map((b) => String(recordAt(b).name));
  const bpwOf = (name: string) => {
    const m = name.match(/(\d+(?:\.\d+)?)\s*bpw/i);
    return m?.[1] ? parseFloat(m[1]) : null;
  };
  return names.sort((a, b) => {
    const [ba, bb] = [bpwOf(a), bpwOf(b)];
    if (ba !== null && bb !== null) return bb - ba;
    if (ba !== null) return -1;
    if (bb !== null) return 1;
    return a.localeCompare(b);
  });
}

interface HfFile {
  path: string;
  size: number;
  url: string;
}

async function getHfModelFiles(
  repo: string,
  revision: string | undefined,
  token?: string,
): Promise<HfFile[]> {
  const rev = revision || 'main';
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fromHuggingFace<unknown>(
    `https://huggingface.co/api/models/${repo}/tree/${encodeURIComponent(rev)}?recursive=true`,
    { headers },
  );
  return listAt(res.data)
    .map((raw) => recordAt(raw))
    .filter((item) => item.type === 'file')
    .map((item) => ({
      path: String(item.path),
      size: countOf(item.size),
      url: `https://huggingface.co/${repo}/resolve/${rev}/${String(item.path)}`,
    }));
}

export async function getHfModelSize(
  repo: string,
  revision: string | undefined,
  token?: string,
): Promise<{ totalBytes: number; fileCount: number }> {
  const files = await getHfModelFiles(repo, revision, token);
  return { totalBytes: files.reduce((sum, f) => sum + f.size, 0), fileCount: files.length };
}

export async function getHfModelConfig(
  repo: string,
  revision: string | undefined,
  token?: string,
): Promise<JsonRecord> {
  const rev = revision || 'main';
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fromHuggingFace<unknown>(
    `https://huggingface.co/${repo}/raw/${encodeURIComponent(rev)}/config.json`,
    { headers },
  );
  const config = recordAt(res.data);
  return config.text_config ? { ...config, ...recordAt(config.text_config) } : config;
}

const CACHE_MODE_BYTES_PER_ELEMENT: Record<string, number> = {
  FP16: 2, Q8: 1, Q6: 0.75, Q4: 0.5,
};

export function estimateKvCacheBytes(
  config: JsonRecord,
  maxSeqLen: number,
  cacheMode: string | undefined,
): number {
  const fullAttentionLayers = Array.isArray(config.layer_types)
    ? listAt(config, 'layer_types').filter((t) => t === 'full_attention').length
    : (positive(config.num_hidden_layers) ?? 32);

  const hiddenSize = positive(config.hidden_size);
  const attentionHeads = positive(config.num_attention_heads);
  const headDim = positive(config.head_dim) ?? (hiddenSize && attentionHeads ? hiddenSize / attentionHeads : 128);
  const numKvHeads = positive(config.num_key_value_heads) ?? attentionHeads ?? 8;
  const bytesPerElement = CACHE_MODE_BYTES_PER_ELEMENT[cacheMode || 'FP16'] ?? 2;

  return 2 * numKvHeads * headDim * bytesPerElement * fullAttentionLayers * maxSeqLen;
}

