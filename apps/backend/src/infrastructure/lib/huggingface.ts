import { type JsonRecord, listAt, recordAt } from '../../platform/lib/json-shapes.js';
import axios from 'axios';
import { thrownFor, type DependencyReporter } from '../../platform/lib/dependencies.js';
import { RAD_HEADER_BYTES, radConfigOf, radLayoutOf } from './rad-header.js';

let reporter: DependencyReporter | undefined;

export function reportHuggingFaceTo(to: DependencyReporter): void {
  reporter = to;
}

async function fromHuggingFace<T>(url: string, options: { params?: Record<string, string>; headers?: Record<string, string>; responseType?: 'arraybuffer'; maxContentLength?: number } = {}): Promise<{ data: T; status: number }> {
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
  pipeline?: string;
}

const countOf = (value: unknown): number => (typeof value === 'number' && value ? value : 0);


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

export const CHAT_PIPELINES = ['text-generation', 'image-text-to-text'] as const;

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
    ...CHAT_PIPELINES.map((pipelineTag) => searchHfModels(typed, { pipelineTag, limit })),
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

export const RADIANCE_PUBLISHER = 'StillDeadcode';
const RAD = '.rad';

export interface RadianceModelFound {
  id: string;
  likes: number;
  tags: string[];
  pipeline?: string;
  lastModified?: string;
}

export async function searchRadianceModels(query: string): Promise<RadianceModelFound[]> {
  const typed = query.trim();
  const params: Record<string, string> = { author: RADIANCE_PUBLISHER, full: 'true', sort: 'lastModified', direction: '-1', limit: '1000', ...(typed ? { search: typed } : {}) };
  const res = await fromHuggingFace<unknown>('https://huggingface.co/api/models', { params });
  return listAt(res.data)
    .filter((m) => listAt(m, 'siblings').some((file) => String(recordAt(file).rfilename).endsWith(RAD)))
    .map((m) => {
      const { id, likes, pipeline_tag: pipeline, lastModified } = recordAt(m);
      return {
        id: String(id), likes: countOf(likes), tags: listAt(m, 'tags').map(String),
        ...(typeof pipeline === 'string' ? { pipeline } : {}),
        ...(typeof lastModified === 'string' ? { lastModified } : {}),
      };
    });
}

export interface RadFile {
  file: string;
  bytes: number;
}

export async function getRadFiles(repo: string, token?: string): Promise<RadFile[]> {
  const files = (await getHfModelFiles(repo, undefined, token)).filter((file) => file.path.endsWith(RAD));
  if (files.length === 0) throw new Error(`${repo} has no ${RAD} file for Radiance to serve`);
  return files.map((file) => ({ file: file.path, bytes: file.size })).sort((a, b) => a.file.localeCompare(b.file));
}

export async function radFileBytes(repo: string, file: string, token?: string): Promise<number> {
  const found = (await getHfModelFiles(repo, undefined, token)).find((listed) => listed.path === file);
  if (!found) throw new Error(`${repo} has no file ${file}`);
  return found.size;
}

export async function hfPipelineOf(repo: string, token?: string): Promise<string> {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fromHuggingFace<unknown>(`https://huggingface.co/api/models/${repo}`, { headers });
  const pipeline = recordAt(res.data).pipeline_tag;
  if (typeof pipeline !== 'string' || !pipeline) throw new Error(`Hugging Face names no pipeline for ${repo}, so what it does is not known`);
  return pipeline;
}

async function radBytes(repo: string, file: string, start: number, end: number, token: string | undefined): Promise<Uint8Array> {
  const path = file.split('/').map(encodeURIComponent).join('/');
  const res = await fromHuggingFace<ArrayBuffer>(`https://huggingface.co/${repo}/resolve/main/${path}`, {
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Range: `bytes=${start}-${end}` },
    responseType: 'arraybuffer',
    maxContentLength: end - start + 1,
  });
  if (res.status !== 206) throw new Error(`Hugging Face answered ${res.status} for bytes ${start} to ${end} of ${repo}/${file}, not that part alone`);
  return new Uint8Array(res.data);
}

export async function radConfigOfFile(repo: string, file: string, token?: string): Promise<{ config: JsonRecord } | { problem: string }> {
  const layout = radLayoutOf(file, await radBytes(repo, file, 0, RAD_HEADER_BYTES - 1, token));
  if ('problem' in layout) return layout;
  return { config: radConfigOf(file, layout, await radBytes(repo, file, layout.tablesStart, layout.tablesEnd - 1, token)) };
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
  return recordAt(res.data);
}

const WEIGHT_FORMATS = ['.safetensors', '.bin'];

export async function getHfWeightBytes(
  repo: string,
  revision: string | undefined,
  token?: string,
): Promise<number> {
  const files = await getHfModelFiles(repo, revision, token);
  for (const format of WEIGHT_FORMATS) {
    const weights = files.filter((file) => file.path.endsWith(format));
    if (weights.length > 0) return weights.reduce((sum, file) => sum + file.size, 0);
  }
  throw new Error(`${repo}@${revision || 'main'} has no ${WEIGHT_FORMATS.join(' or ')} weights`);
}

