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

export interface AppRecord { status: string; failure?: string; asked?: { refused?: { why: string } } }

export function destroyFailed(before: AppRecord, now: AppRecord): string | undefined {
  if (now.asked?.refused) return `destroying it was refused: ${now.asked.refused.why}`;
  if (now.status !== 'failed' || (before.status === 'failed' && before.failure === now.failure)) return undefined;
  return `destroying it failed: ${now.failure ?? 'and its record says no reason'}`;
}
