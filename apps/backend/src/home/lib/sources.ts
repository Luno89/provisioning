import { awaitingReview, type Branch, type Leaf } from '../../projects/lib/leaves.js';
import type { ApprovalWaiting, ReleaseWaiting, StoryToReview } from './needs-you.js';

export interface PlanRecords {
  leaves: readonly Leaf[];
  branches: readonly Pick<Branch, 'id' | 'treeId'>[];
  trees: readonly { id: string; name: string }[];
}

export function storiesToReview({ leaves, branches, trees }: PlanRecords, ownerId: string): StoryToReview[] {
  return leaves.flatMap((leaf) => {
    if (leaf.ownerId !== ownerId || !awaitingReview(leaf) || !leaf.claim) return [];
    const branch = branches.find((entry) => entry.id === leaf.branchId);
    const tree = branch && trees.find((entry) => entry.id === branch.treeId);
    return branch && tree ? [{ leafId: leaf.id, title: leaf.title, branchId: branch.id, treeId: tree.id, plan: tree.name, claimedAt: leaf.claim.at }] : [];
  });
}

export interface ReleaseRecord {
  id: string;
  projectId: string;
  commit: string;
  state: string;
  updatedAt: string;
}

export const WAITS_FOR_A_YES = 'preview';

export function releasesWaiting(releases: readonly ReleaseRecord[], projects: readonly { id: string; name: string }[]): ReleaseWaiting[] {
  return releases
    .filter((release) => release.state === WAITS_FOR_A_YES)
    .map((release) => ({
      id: release.id,
      projectId: release.projectId,
      project: projects.find((project) => project.id === release.projectId)?.name ?? 'a project that is gone',
      commit: release.commit,
      since: release.updatedAt,
    }));
}

export interface ApprovalRecord {
  id: string;
  ownerId: string;
  leafId: string;
  projectId?: string | undefined;
  command: string;
  status: string;
  createdAt: string;
}

export function approvalsWaiting(approvals: readonly ApprovalRecord[], ownerId: string): ApprovalWaiting[] {
  return approvals
    .filter((approval) => approval.ownerId === ownerId && approval.status === 'pending')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(({ id, leafId, projectId, command, createdAt }) => ({ id, leafId, ...(projectId ? { projectId } : {}), command, createdAt }));
}
