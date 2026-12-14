import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { KoalasCluster } from './sandboxes/kube.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { createEngineHost, storesFromDatabase } from './host.js';
import { seedAll } from '../scripts/seed-all.js';
import { seededPersonas } from '../extensions/seeds.js';
import { grantHeld, grantsHeldInMemory, hostGrants } from '../engine/testing/run-grants.js';
import { NO_MEMORY_INDEX } from './testing/host-fixtures.js';

const hostFor = async () => {
  const db = memoryDatabase();
  await seedAll(db);
  const grove = seededPersonas().find((persona) => persona.slug === 'grove')!;
  await db.engine.saveEnginePersona({ ...grove, ownerId: 'bo', description: 'Grows Bo\'s trees the way Bo likes them.' });
  const grants = grantsHeldInMemory();
  const grantId = await grantHeld(grants, { ownerId: 'bo', runId: 'r1' });
  const host = createEngineHost({ runGrants: hostGrants(grants), models: {} as never, cluster: mock<KoalasCluster>(), registry: { none: 'this test builds no workspace images' }, revokeRegistryPushToken: async () => undefined, stores: storesFromDatabase(db, NO_MEMORY_INDEX), mcpHostedUrl: async () => undefined });
  return (name: string, args: Record<string, unknown>) => host.tools.run({ ticket: { runId: 'r1', depth: 0, ownerId: 'bo', grantId, agentSlug: 'koala', trigger: 'user', conversationId: 'c1' }, nodeId: 'n', name, arguments: JSON.stringify(args) }, 1);
};

describe('a tree type described to the planner by the engine host', () => {
  it('names the person\'s own agent that grows it, in their words, and offers only what its workspace image does not already have', async () => {
    const call = await hostFor();
    const described = await call('describe_tree_type', { type: 'odoo-addons' });
    expect(described.ok, described.content).toBe(true);
    const content = described.content ?? '';
    expect(content).toContain('The grove agent grows it — Grows Bo\'s trees the way Bo likes them.');
    const offered = content.split('\n').find((line) => line.startsWith('It can be given any of these'))!;
    expect(offered).toContain('jq (');
    expect(offered).not.toContain('playwright (');
  });
});
