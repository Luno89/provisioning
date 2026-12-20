import { allowed, authorize, projectResource, type Decision, type ProjectAction, type ProjectRole } from '../../platform/lib/permissions.js';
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

type Refused = Extract<Decision, { allowed: false }>;

export type GroveRef = { tree: string } | { branch: string } | { leaf: string };

export type GroveReached = { ownerId: string } | { status: 403 | 404; error: string };

export function treeOf(grove: Pick<Grove, 'trees' | 'branches' | 'leaves'>, ref: GroveRef): Tree | undefined {
  if ('leaf' in ref) {
    const leaf = grove.leaves.find((held) => held.id === ref.leaf);
    const tree = leaf ? treeOf(grove, { branch: leaf.branchId }) : undefined;
    return tree && tree.ownerId === leaf?.ownerId ? tree : undefined;
  }
  if ('branch' in ref) {
    const branch = grove.branches.find((held) => held.id === ref.branch);
    const tree = branch ? grove.trees.find((held) => held.id === branch.treeId) : undefined;
    return tree && tree.ownerId === branch?.ownerId ? tree : undefined;
  }
  return grove.trees.find((held) => held.id === ref.tree);
}

export function groveReach(principal: Principal, grove: Grove, ref: GroveRef, action: ProjectAction, missing: string): GroveReached {
  const tree = treeOf(grove, ref);
  if (!tree || tree.ownerId === principal.id) return { ownerId: principal.id };
  const decisions = (tree.projectIds ?? [])
    .map((id) => grove.projects.find((held) => held.id === id && held.ownerId === tree.ownerId))
    .filter((project): project is GroveProject => project !== undefined)
    .map((project) => authorize(principal, action, projectResource(project)));
  if (decisions.some((decision) => decision.allowed)) return { ownerId: tree.ownerId };
  const refused = decisions.find((decision): decision is Refused => !decision.allowed && decision.status === 403);
  return refused ? { status: 403, error: refused.error } : { status: 404, error: missing };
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
