import { allowed, projectResource, type ProjectRole } from '../../platform/lib/permissions.js';
import type { Principal } from '../../platform/index.js';
import type { Branch, Leaf } from './leaves.js';
import type { Tree } from './trees.js';

export interface GroveProject {
  id: string;
  ownerId?: string | undefined;
  roles: readonly ProjectRole[];
}

export interface Grove {
  projects: readonly GroveProject[];
  trees: readonly Tree[];
  branches: readonly Branch[];
  leaves: readonly Leaf[];
}

export interface SeenGrove {
  trees: Tree[];
  branches: Branch[];
  leaves: Leaf[];
}

export function groveSeenBy(principal: Principal, grove: Grove): SeenGrove {
  const projectSeen = (id: string): boolean => {
    const project = grove.projects.find((held) => held.id === id);
    return project !== undefined && allowed(principal, 'see', projectResource(project));
  };
  const trees = grove.trees.filter((tree) => tree.ownerId === principal.id || (tree.projectIds ?? []).some(projectSeen));
  const treeOwners = new Map(trees.map((tree) => [tree.id, tree.ownerId]));
  const branches = grove.branches.filter((branch) => branch.ownerId === principal.id || treeOwners.get(branch.treeId) === branch.ownerId);
  const branchOwners = new Map(branches.map((branch) => [branch.id, branch.ownerId]));
  const leaves = grove.leaves.filter((leaf) => leaf.ownerId === principal.id || branchOwners.get(leaf.branchId) === leaf.ownerId);
  return { trees, branches, leaves };
}
