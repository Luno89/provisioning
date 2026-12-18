import type { JsonRecord } from '../../platform/index.js';
import { RADIANCE_VERSION } from './model-images.js';

export const RAD_HEADER_BYTES = 248;
export const RAD_FORMAT = 2;
const MAGIC = 'RAD1';
const KV_BYTES = 24;
const STRING = 2;
const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

export interface RadLayout {
  version: number;
  strOff: number;
  strBytes: number;
  metaOff: number;
  metaCount: number;
  tablesStart: number;
  tablesEnd: number;
}

const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const offsetAt = (data: DataView, at: number): number => Number(data.getBigUint64(at, true));

export function radLayoutOf(file: string, head: Uint8Array): RadLayout | { problem: string } {
  if (head.length < RAD_HEADER_BYTES) return { problem: `${file} is cut short: its header is ${head.length} bytes, not ${RAD_HEADER_BYTES}` };
  if (new TextDecoder('latin1').decode(head.slice(0, 4)) !== MAGIC) return { problem: `${file} is not a .rad file: it does not start with ${MAGIC}` };
  const data = view(head);
  const version = data.getUint32(4, true);
  if (version !== RAD_FORMAT) return { problem: `${file} is .rad format ${version}, and Radiance ${RADIANCE_VERSION} reads only format ${RAD_FORMAT}: pick a file converted for it` };
  const strOff = offsetAt(data, 56);
  const strBytes = offsetAt(data, 64);
  const metaOff = offsetAt(data, 72);
  const metaCount = offsetAt(data, 80);
  return {
    version, strOff, strBytes, metaOff, metaCount,
    tablesStart: Math.min(strOff, metaOff),
    tablesEnd: Math.max(strOff + strBytes, metaOff + metaCount * KV_BYTES),
  };
}

const valueOf = (text: string): unknown => {
  const parts = text.split(' ').map((part) => (NUMBER.test(part) ? Number(part) : part));
  return parts.length > 1 ? parts : parts[0];
};

function placed(config: JsonRecord, file: string, key: string, value: unknown): void {
  const path = key.split('.');
  let here = config;
  for (const step of path.slice(0, -1)) {
    const next = here[step] ?? {};
    if (typeof next !== 'object' || next === null || Array.isArray(next)) throw new Error(`${file} names ${key} inside ${step}, which it also gives a value`);
    here[step] = next;
    here = next as JsonRecord;
  }
  here[path[path.length - 1]!] = value;
}

export function radConfigOf(file: string, layout: RadLayout, tables: Uint8Array): JsonRecord {
  const data = view(tables);
  const decoder = new TextDecoder('utf-8');
  const stringAt = (offset: number): string => {
    const start = layout.strOff - layout.tablesStart + offset;
    const end = tables.indexOf(0, start);
    if (offset >= layout.strBytes || end < 0) throw new Error(`${file} names a string outside its string blob`);
    return decoder.decode(tables.slice(start, end));
  };
  const config: JsonRecord = {};
  for (let i = 0; i < layout.metaCount; i += 1) {
    const at = layout.metaOff - layout.tablesStart + i * KV_BYTES;
    if (data.getUint32(at + 8, true) !== STRING) continue;
    placed(config, file, stringAt(offsetAt(data, at)), valueOf(stringAt(offsetAt(data, at + 16))));
  }
  return config;
}
