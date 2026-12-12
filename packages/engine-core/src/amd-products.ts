import { AMDGPU_IDS } from './amdgpu-ids.js';

const BARE = 'gpu';
const LONGEST = 63;
const VENDOR_WORDS = new Set(['amd', 'ati']);
const FILLER = new Set(['amd', 'ati', 'instinct', 'radeon', 'graphics', 'series']);

const truncated = (name: string): string => name.slice(0, LONGEST).replace(/^[-._]+|[-._]+$/g, '');

const sanitized = (name: string): string => {
  let out = '';
  for (const char of name.trim().toLowerCase()) out += /^[a-z0-9.-]$/.test(char) ? char : '-';
  while (out.includes('--')) out = out.replaceAll('--', '-');
  return truncated(out);
};

const idOf = (id: string): string => id.trim().toLowerCase().replace(/^0x/, '').toUpperCase();

const withoutWords = (marketing: string, drop: ReadonlySet<string>): string => {
  const alternatives = marketing.split('/').flatMap((alternative) => {
    const kept = alternative.toLowerCase().split(/\s+/).filter(Boolean).map(sanitized).filter((word) => word !== '' && !drop.has(word));
    return kept.length ? [kept.join('-')] : [];
  });
  return alternatives.length ? truncated(`${BARE}-${alternatives.join('_')}`) : '';
};

const qualified = (marketing: string): string => withoutWords(marketing, VENDOR_WORDS);

const shortened = (marketing: string): string => withoutWords(marketing, FILLER) || qualified(marketing);

function entriesOf(table: string): { id: string; marketing: string }[] {
  const entries: { id: string; marketing: string }[] = [];
  for (const raw of table.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const first = line.indexOf(',');
    const second = first < 0 ? -1 : line.indexOf(',', first + 1);
    if (second < 0) continue;
    const device = idOf(line.slice(0, first));
    const revision = idOf(line.slice(first + 1, second));
    const marketing = line.slice(second + 1).trim();
    if (device && revision && marketing) entries.push({ id: `${device}:${revision}`, marketing });
  }
  return entries;
}

export function amdPluginResources(table: string): Map<string, string> {
  const marketing = new Map<string, string>();
  const products: string[] = [];
  for (const entry of entriesOf(table)) {
    if (marketing.has(entry.id)) continue;
    marketing.set(entry.id, entry.marketing);
    products.push(entry.marketing);
  }
  const canonical = new Map<string, string>();
  for (const product of products) if (!canonical.has(product.toLowerCase())) canonical.set(product.toLowerCase(), product);
  const claims = new Map<string, string[]>();
  for (const product of canonical.values()) {
    const short = shortened(product);
    if (short) claims.set(short, [...(claims.get(short) ?? []), product]);
  }
  const resources = new Map<string, string>();
  for (const [short, claimants] of claims) {
    if (claimants.length === 1) resources.set(claimants[0]!, short);
    else for (const product of claimants) resources.set(product, qualified(product));
  }
  const index = new Map<string, string>();
  for (const [id, product] of marketing) {
    const name = resources.get(canonical.get(product.toLowerCase()) ?? '');
    if (name && name !== BARE) index.set(id, name);
  }
  return index;
}

let pinned: Map<string, string> | undefined;

export function amdPluginResource(device: string, revision: string): string {
  pinned ??= amdPluginResources(AMDGPU_IDS);
  return `amd.com/${pinned.get(`${idOf(device)}:${idOf(revision)}`) ?? BARE}`;
}
