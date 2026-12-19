import { allowed } from '../../platform/lib/permissions.js';
import type { Principal } from '../../platform/index.js';
import type { Branch, Leaf } from './leaves.js';
import type { Tree } from './trees.js';

export interface Grove {
  trees: readonly Tree[];
  branches: readonly Branch[];
  leaves: readonly Leaf[];
}

export interface SeenGrove {
  trees: Tree[];
  branches: Branch[];
  leaves: Leaf[];
}

const treeSeen = (principal: Principal, tree: Tree): boolean =>
  tree.ownerId === principal.id || (tree.projectIds ?? []).some((id) => allowed(principal, 'see', { kind: 'project', id, ownerId: tree.ownerId }));

export function groveSeenBy(principal: Principal, grove: Grove): SeenGrove {
  const trees = grove.trees.filter((tree) => treeSeen(principal, tree));
  const treeOwners = new Map(trees.map((tree) => [tree.id, tree.ownerId]));
  const branches = grove.branches.filter((branch) => branch.ownerId === principal.id || treeOwners.get(branch.treeId) === branch.ownerId);
  const branchOwners = new Map(branches.map((branch) => [branch.id, branch.ownerId]));
  const leaves = grove.leaves.filter((leaf) => leaf.ownerId === principal.id || branchOwners.get(leaf.branchId) === leaf.ownerId);
  return { trees, branches, leaves };
}
