import { asStored } from '../../platform/testing/as-stored.js';
import { randomUUID } from 'node:crypto';
import type { PartialInfo, ProjectDeletionAsked, ProjectMetadata, ProjectRemoval } from '../../platform/index.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import { mergeRecord } from '../../platform/lib/merge-record.js';
import type { Tx } from '../../platform/lib/transaction.js';
import { copied, MemoryRecords, collectionIn, removeWhere, updateWhere, type Collections } from '../../platform/testing/memory-records.js';
import type { Design, DesignApproval } from '../lib/designs.js';
import type { Branch, Leaf } from '../lib/leaves.js';
import type { PlanProposal } from '../lib/plan-proposals.js';
import type { DeletionProgress } from '../lib/project-deletion.js';
import type { GiteaAccount } from '../lib/projects.js';
import { tokenKey, type TokenToRevoke } from '../lib/gitea-tokens.js';
import type { SecretRequest, SecretRequestFilter } from '../lib/secret-requests.js';
import type { Task } from '../lib/tasks.js';
import type { Tree } from '../lib/trees.js';
import type { TreeTypeSpec } from '../lib/tree-types.js';
import { visitId, type ProjectVisit, type VisitMark } from '../lib/visits.js';
import type { ProjectsStore } from '../store.js';

function stored<T extends { id: string }>(row: T): T {
  const { id, ...rest } = row;
  return { ...asStored(rest), id } as T;
}

const claimedRepository = (project: ProjectMetadata): string | undefined =>
  typeof project.giteaOwner === 'string' && project.giteaOwner > '' && typeof project.giteaRepo === 'string' && project.giteaRepo > ''
    ? JSON.stringify([project.giteaOwner, project.giteaRepo])
    : undefined;

export class MemoryProjectsStore implements ProjectsStore {
  private readonly projects: MemoryRecords<ProjectMetadata>;
  private readonly treeTypes: Map<string, TreeTypeSpec>;
  private readonly giteaAccounts: Map<string, GiteaAccount>;
  private readonly tokensToRevoke: Map<string, TokenToRevoke>;
  private readonly trees: MemoryRecords<Tree>;
  private readonly branches: MemoryRecords<Branch>;
  private readonly leaves: MemoryRecords<Leaf>;
  private readonly tasks: MemoryRecords<Task>;
  private readonly planProposals: MemoryRecords<PlanProposal>;
  private readonly designs: MemoryRecords<Design>;
  private readonly secretRequests: MemoryRecords<SecretRequest>;
  private readonly projectVisits: MemoryRecords<ProjectVisit>;

  constructor(private readonly collections: Collections = new Map()) {
    this.projects = new MemoryRecords(collectionIn<ProjectMetadata>(collections, 'projects'));
    this.treeTypes = collectionIn<TreeTypeSpec>(collections, 'treeTypes');
    this.giteaAccounts = collectionIn<GiteaAccount>(collections, 'giteaAccounts');
    this.tokensToRevoke = collectionIn<TokenToRevoke>(collections, 'giteaTokensToRevoke');
    this.designs = new MemoryRecords(collectionIn<Design>(collections, 'designs'));
    this.secretRequests = new MemoryRecords(collectionIn<SecretRequest>(collections, 'secretRequests'));
    this.projectVisits = new MemoryRecords(collectionIn<ProjectVisit>(collections, 'projectVisits'));
    this.trees = new MemoryRecords(collectionIn<Tree>(collections, 'trees'));
    this.branches = new MemoryRecords(collectionIn<Branch>(collections, 'branches'));
    this.leaves = new MemoryRecords(collectionIn<Leaf>(collections, 'leaves'));
    this.tasks = new MemoryRecords(collectionIn<Task>(collections, 'tasks'));
    this.planProposals = new MemoryRecords(collectionIn<PlanProposal>(collections, 'planProposals'));
  }

  async getProjectGroup(projectId: string): Promise<string | undefined> {
    const link = collectionIn<{ group?: unknown }>(this.collections, 'hubLinks').get(projectId);
    return typeof link?.group === 'string' ? link.group : undefined;
  }

  async ensureIndexes(): Promise<void> {}

  async removeProjectRecords(projectId: string): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    for (const name of ['pipelineRuns', 'odooReleases', 'corpus', 'designs','secretRequests', 'pendingApprovals', 'projectVisits', 'tasks']) {
      const deleted = removeWhere(this.collections, name, (row) => row.projectId === projectId);
      if (deleted) removed[name] = deleted;
    }
    for (const name of ['conversations', 'memories']) {
      const modified = updateWhere(this.collections, name, (row) => row.projectId === projectId, (row) => {
        delete row.projectId;
      });
      if (modified) removed[`${name} unlinked`] = modified;
    }
    if (this.projects.delete(projectId)) removed.projects = 1;
    return removed;
  }

  async markVisit(mark: VisitMark): Promise<void> {
    const { projectId, personId, at } = mark;
    const id = visitId(mark);
    const before = this.projectVisits.get(id)?.lastAt;
    this.projectVisits.put({ id, ownerId: personId, projectId, lastAt: before !== undefined && before > at ? before : at });
  }

  async getVisits(projectId: string): Promise<ProjectVisit[]> {
    return this.projectVisits.all().filter((visit) => visit.projectId === projectId);
  }

  async getProjects(): Promise<ProjectMetadata[]> {
    return this.projects.all();
  }

  async saveProject(project: ProjectMetadata): Promise<void> {
    const repository = claimedRepository(stored(project));
    if (repository !== undefined) {
      const taken = this.projects.all().some((other) => other.id !== project.id && claimedRepository(other) === repository);
      if (taken) throw new Error(`E11000 duplicate key error: giteaOwner_1_giteaRepo_1 dup key: ${repository}`);
    }
    const kept = this.projects.get(project.id)?.removal;
    const next: ProjectMetadata = { ...project };
    delete next.removal;
    this.projects.put(stored(kept ? { ...next, removal: kept } : next));
  }

  async markDeleting(projectId: string, mark: ProjectDeletionAsked): Promise<boolean> {
    const project = this.projects.get(projectId);
    if (!project || project.removal) return false;
    this.projects.put(stored({ ...project, removal: { ...mark, phase: 'deleting' } }));
    return true;
  }

  async holdOpenIn(_tx: Tx, projectId: string): Promise<boolean> {
    const project = this.projects.get(projectId);
    return project !== undefined && project.removal === undefined;
  }

  async archive(projectId: string): Promise<boolean> {
    const project = this.projects.get(projectId);
    if (project?.removal?.phase !== 'deleting') return false;
    this.projects.put(stored({ ...project, removal: { ...project.removal, phase: 'archived' } }));
    return true;
  }

  async restore(projectId: string, name: string): Promise<boolean> {
    const project = this.projects.get(projectId);
    if (project?.removal?.phase !== 'archived') return false;
    const { removal: _gone, ...open } = project;
    this.projects.put(stored({ ...open, name }));
    return true;
  }

  async deletedProjects(ownerId: string): Promise<ProjectMetadata[]> {
    return this.projects.all().filter((project) => project.ownerId === ownerId && project.removal?.phase === 'archived');
  }

  async markedProjectIds(ownerId: string): Promise<string[]> {
    return this.projects.all().filter((project) => project.ownerId === ownerId && project.removal).map((project) => project.id);
  }

  async deletion(projectId: string): Promise<ProjectRemoval | undefined> {
    return this.projects.get(projectId)?.removal;
  }

  async saveDeletionProgress(projectId: string, progress: DeletionProgress): Promise<boolean> {
    const project = this.projects.get(projectId);
    if (!project?.removal || (project.removal.progress && project.removal.progress.seq >= progress.seq)) return false;
    this.projects.put(stored({ ...project, removal: { ...project.removal, progress } }));
    return true;
  }

  async saveProjectInfo(project: PartialInfo<ProjectMetadata>): Promise<ProjectMetadata> {
    const id = project.id || randomUUID();
    const previous = this.projects.get(id);
    const merged = mergeRecord(previous, project as Partial<ProjectMetadata>);
    const next: ProjectMetadata = {
      ...merged,
      id,
      name: merged.name || '',
      giteaOwner: merged.giteaOwner || '',
      giteaRepo: merged.giteaRepo || '',
      appType: merged.appType || 'gitapp',
      roles: merged.roles ?? [COLLABORATOR_ROLE],
      createdAt: merged.createdAt || new Date().toISOString(),
    };
    await this.saveProject(next);
    return copied(next);
  }

  async giveProjectsRoles(): Promise<{ projects: number }> {
    let given = 0;
    for (const project of this.projects.all()) {
      const kept: Partial<Pick<ProjectMetadata, 'roles'>> = project;
      if (kept.roles !== undefined) continue;
      this.projects.put({ ...project, roles: [COLLABORATOR_ROLE] });
      given += 1;
    }
    return { projects: given };
  }

  async forgetClientFiles(): Promise<number> {
    let forgotten = 0;
    for (const project of this.projects.all()) {
      if (!('clientFiles' in project)) continue;
      delete project.clientFiles;
      this.projects.put(project);
      forgotten += 1;
    }
    return forgotten;
  }

  async getTreeTypes(ownerId?: string): Promise<TreeTypeSpec[]> {
    const all = [...this.treeTypes.values()].map(copied);
    return ownerId ? all.filter((type) => type.ownerId === ownerId || !('ownerId' in type)) : all;
  }

  async saveTreeType(treeType: TreeTypeSpec): Promise<void> {
    const { _id: _ignored, ...doc } = treeType as TreeTypeSpec & { _id?: unknown };
    this.treeTypes.set(`${treeType.ownerId}:${treeType.id}`, copied(asStored(doc)));
  }

  async deleteTreeType(id: string, ownerId: string): Promise<void> {
    this.treeTypes.delete(`${ownerId}:${id}`);
  }

  async getGiteaAccount(ownerId: string): Promise<GiteaAccount | null> {
    const account = this.giteaAccounts.get(ownerId);
    return account ? copied(account) : null;
  }

  async saveGiteaAccount(account: GiteaAccount): Promise<void> {
    this.giteaAccounts.set(account.ownerId, copied(asStored(account)));
  }

  async keepFirstGiteaAccount(account: GiteaAccount): Promise<GiteaAccount> {
    if (!this.giteaAccounts.has(account.ownerId)) this.giteaAccounts.set(account.ownerId, copied(asStored(account)));
    return copied(this.giteaAccounts.get(account.ownerId)!);
  }

  async saveTokenToRevoke(token: TokenToRevoke): Promise<void> {
    this.tokensToRevoke.set(tokenKey(token), copied(asStored(token)));
  }

  async getTokensToRevoke(): Promise<TokenToRevoke[]> {
    return [...this.tokensToRevoke.values()].map(copied);
  }

  async dropTokenToRevoke(token: Pick<TokenToRevoke, 'username' | 'name'>): Promise<void> {
    this.tokensToRevoke.delete(tokenKey(token));
  }

  async getTrees(): Promise<Tree[]> {
    return this.trees.all();
  }

  async saveTree(tree: Tree): Promise<void> {
    this.trees.put(stored(tree));
  }

  async deleteTree(id: string): Promise<void> {
    this.trees.delete(id);
  }

  async getBranches(): Promise<Branch[]> {
    return this.branches.all();
  }

  async saveBranch(branch: Branch): Promise<void> {
    this.branches.put(stored(branch));
  }

  async deleteBranch(id: string): Promise<void> {
    this.branches.delete(id);
  }

  async getLeaves(): Promise<Leaf[]> {
    return this.leaves.all();
  }

  async saveLeaf(leaf: Leaf): Promise<void> {
    this.leaves.put(stored(leaf));
  }

  async setLeafPoints(ownerId: string, id: string, points: number | undefined): Promise<boolean> {
    const leaf = this.leaves.get(id);
    if (leaf?.ownerId !== ownerId) return false;
    this.leaves.put(stored({ ...leaf, points }));
    return true;
  }

  async deleteLeaf(id: string): Promise<void> {
    this.leaves.delete(id);
  }

  async getTasks(ownerId?: string): Promise<Task[]> {
    const all = this.tasks.all();
    return ownerId ? all.filter((task) => task.ownerId === ownerId) : all;
  }

  async saveTask(task: Task): Promise<void> {
    this.tasks.put(stored(task));
  }

  async deleteTask(id: string): Promise<void> {
    this.tasks.delete(id);
  }

  async getPlanProposals(ownerId: string, conversationId?: string): Promise<PlanProposal[]> {
    return this.planProposals
      .all()
      .filter((proposal) => proposal.ownerId === ownerId && (conversationId === undefined || proposal.conversationId === conversationId))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  async getPlanProposal(ownerId: string, id: string): Promise<PlanProposal | undefined> {
    const proposal = this.planProposals.get(id);
    return proposal && proposal.ownerId === ownerId ? proposal : undefined;
  }

  async savePlanProposal(proposal: PlanProposal): Promise<void> {
    this.planProposals.put(stored(proposal));
  }

  async deletePlanProposal(ownerId: string, id: string): Promise<void> {
    if (this.planProposals.get(id)?.ownerId === ownerId) this.planProposals.delete(id);
  }

  async getDesigns(ownerId: string): Promise<Design[]> {
    return this.designs.all().filter((design) => design.ownerId === ownerId).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  async saveDesign(design: Design, over?: string): Promise<boolean> {
    const held = this.designs.get(design.id);
    if (over !== undefined && held?.updatedAt !== over) return false;
    this.designs.put(stored({ ...design, approval: held?.approval }));
    return true;
  }

  async setDesignApproval(ownerId: string, id: string, approval: DesignApproval | undefined): Promise<boolean> {
    const design = this.designs.get(id);
    if (design?.ownerId !== ownerId) return false;
    this.designs.put(stored({ ...design, approval }));
    return true;
  }

  async getSecretRequests(ownerId: string, filter: SecretRequestFilter = {}): Promise<SecretRequest[]> {
    return this.secretRequests
      .all()
      .filter(
        (request) =>
          request.ownerId === ownerId &&
          (filter.conversationId === undefined || request.conversationId === filter.conversationId) &&
          (filter.projectId === undefined || request.projectId === filter.projectId) &&
          (filter.treeId === undefined || request.treeId === filter.treeId),
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }

  async getSecretRequest(ownerId: string, id: string): Promise<SecretRequest | undefined> {
    const request = this.secretRequests.get(id);
    return request && request.ownerId === ownerId ? request : undefined;
  }

  async saveSecretRequest(request: SecretRequest): Promise<void> {
    this.secretRequests.put(stored(request));
  }

  async deleteSecretRequest(ownerId: string, id: string): Promise<void> {
    if (this.secretRequests.get(id)?.ownerId === ownerId) this.secretRequests.delete(id);
  }
}
