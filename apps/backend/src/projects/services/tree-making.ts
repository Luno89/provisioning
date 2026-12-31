import { v4 as uuidv4 } from 'uuid';
import { resolveTreeType, versionForNewTree, type TreeTypeSpec } from '../lib/tree-types.js';
import type { Tree, TreeInput } from '../lib/trees.js';
import type { ProjectsStore } from '../store.js';

export type TreeReady =
  | { ok: true; tree: Tree; type: TreeTypeSpec }
  | { ok: false; error: string; available?: { id: string; label: string }[] };

export async function readyTree(store: Pick<ProjectsStore, 'getTreeTypes'>, ownerId: string, input: TreeInput): Promise<TreeReady> {
  const type = await resolveTreeType(store, ownerId, input.type);
  if (!type) {
    const available = (await store.getTreeTypes(ownerId)).map(({ id, label }) => ({ id, label }));
    return { ok: false, error: `There is no project type "${input.type}".`, available };
  }
  const version = versionForNewTree(type, input.version);
  if (!version.ok) return { ok: false, error: version.error };
  const now = new Date().toISOString();
  const { version: _asked, ...rest } = input;
  return {
    ok: true,
    type,
    tree: { id: uuidv4(), ownerId, ...rest, ...(version.version ? { version: version.version } : {}), projectIds: [], createdAt: now, updatedAt: now },
  };
}
