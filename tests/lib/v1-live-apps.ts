export type ModelServer = 'vllm' | 'tabbyapi' | 'radiance';

const PREFIX: Record<ModelServer, string> = { vllm: 'v1', tabbyapi: 'v1t', radiance: 'v1r' };
const FIRST_RUN = Date.UTC(2026, 10, 1);

export const v1LiveName = (server: ModelServer, began: number): string => `${PREFIX[server]}-${began.toString(36)}`;

const namedByV1Live = (name: string, appType: string, now: number): boolean => {
  const server = (Object.keys(PREFIX) as ModelServer[]).find((entry) => entry === appType);
  if (!server || !name.startsWith(`${PREFIX[server]}-`)) return false;
  const began = parseInt(name.slice(PREFIX[server].length + 1), 36);
  return Number.isSafeInteger(began) && began >= FIRST_RUN && began <= now && v1LiveName(server, began) === name;
};

export const leftByV1Live = <T extends { name: string; appType?: string; clusterId: string }>(apps: readonly T[], clusterId: string, now: number): T[] =>
  apps.filter((app) => app.clusterId === clusterId && namedByV1Live(app.name, app.appType ?? '', now));

export interface FreshKoala {
  defaultModelId: string | null;
  models: readonly { id: string; name: string; model: string }[];
  apps: readonly { name: string; appType?: string; clusterId: string; status: string }[];
  clusterId: string;
  now: number;
}

export function notFresh({ defaultModelId, models, apps, clusterId, now }: FreshKoala): string | undefined {
  const found: string[] = [];
  if (defaultModelId) {
    const chosen = models.find((entry) => entry.id === defaultModelId);
    found.push(`a default model (${chosen ? `${chosen.name}, serving ${chosen.model}` : defaultModelId}), so it never asks for a first model`);
  }
  const left = new Set(leftByV1Live(apps, clusterId, now));
  const owners = apps.filter((entry) => entry.clusterId === clusterId && !left.has(entry));
  if (owners.length) found.push(`apps of the owner's on ${clusterId} (${owners.map((entry) => `${entry.name}, ${entry.status}`).join('; ')})`);
  return found.length ? `this Koala already has ${found.join(', and ')}; v1 starts from a fresh Koala: npm run dev:reset` : undefined;
}

export interface AppRecord { status: string; failure?: string; asked?: { refused?: { why: string } } }

export function destroyFailed(before: AppRecord, now: AppRecord): string | undefined {
  if (now.asked?.refused) return `destroying it was refused: ${now.asked.refused.why}`;
  if (now.status !== 'failed' || (before.status === 'failed' && before.failure === now.failure)) return undefined;
  return `destroying it failed: ${now.failure ?? 'and its record says no reason'}`;
}
