import type { Database } from '../../platform/index.js';

export async function removeKoalaRecords(db: Pick<Database, 'instances' | 'accounts'>, instanceId: string): Promise<Record<string, number>> {
  const removed: Record<string, number> = { ...await db.instances.deleteInstance(instanceId) };
  for (const [name, count] of Object.entries(await db.accounts.removeSharesToKoala(instanceId))) removed[name] = (removed[name] ?? 0) + count;
  return removed;
}
