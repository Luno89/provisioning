import type { Database, Principal } from '../platform/index.js';
import { treeOutline } from '../projects/lib/tree-outline.js';
import { featureOutline, storyOutline } from '../projects/lib/item-outline.js';
import { usesPoints } from '../projects/lib/points.js';
import { designsOutline } from '../projects/lib/designs.js';
import { projectNamed,projectOutline } from '../projects/lib/project-outline.js';
import { chatFraming, seesBuilds, SOMEONE } from '../engine/lib/conversations.js';
import { primaryProjectId, type Tree } from '../projects/lib/trees.js';

type BindingSources = Pick<Database, 'engine' | 'projects' | 'releases' | 'accounts'>;

const homeOf = (tree: Tree): { projectId?: string } => {
  const projectId = primaryProjectId(tree);
  return projectId ? { projectId } : {};
};

export interface BoundConversation {
  given: Record<string, string>;
  aboutBuilds: boolean;
}

export function conversationBound(db: BindingSources) {
  const statusOf = async (ownerId: string, projectIds: readonly string[], asker: Principal | undefined): Promise<{ text: string; aboutBuilds: boolean }> => {
    const wanted = new Set(projectIds);
    const projects = (await db.projects.getProjects()).filter((project) => project.ownerId === ownerId && wanted.has(project.id));
    if (projects.length === 0) return { text: '', aboutBuilds: false };
    const runs = await db.releases.getPipelineRuns();
    const [designs, leaves] = await Promise.all([db.projects.getDesigns(ownerId), db.projects.getLeaves()]);
    const outlined = designsOutline(designs.filter((design) => wanted.has(design.projectId)), leaves);
    const statuses = await Promise.all(projects.map(async (project) => {
      if (asker && !seesBuilds(asker, { ownerId, projectId: project.id }, [project])) return { text: projectNamed(project), aboutBuilds: false };
      const releases = await db.releases.getOdooReleases(ownerId, project.id);
      const builds = runs.filter((run) => run.projectId === project.id);
      return { text: projectOutline(project, releases, builds), aboutBuilds: releases.length > 0 || builds.length > 0 };
    }));
    return { text: [...statuses.map((status) => status.text), ...(outlined ? [outlined] : [])].join('\n\n'), aboutBuilds: statuses.some((status) => status.aboutBuilds) };
  };

  const subjectOf = async (ownerId: string, conversation: Awaited<ReturnType<BindingSources['engine']['getConversation']>>, asker: Principal | undefined): Promise<BoundConversation | undefined> => {
    if (conversation?.leafId || conversation?.branchId) {
      const leaves = await db.projects.getLeaves();
      const leaf = conversation.leafId ? leaves.find((candidate) => candidate.id === conversation.leafId && candidate.ownerId === ownerId) : undefined;
      const branchId = leaf?.branchId ?? conversation.branchId;
      const branch = (await db.projects.getBranches()).find((candidate) => candidate.id === branchId && candidate.ownerId === ownerId);
      const tree = branch ? (await db.projects.getTrees()).find((candidate) => candidate.id === branch.treeId && candidate.ownerId === ownerId) : undefined;
      if (!branch || !tree || (conversation.leafId && !leaf)) return undefined;
      const points = usesPoints(tree, await db.projects.getProjects());
      if (leaf) {
        const tasks = (await db.projects.getTasks(ownerId)).filter((task) => task.leafId === leaf.id);
        const { text: project, aboutBuilds } = await statusOf(ownerId, tree.projectIds ?? [], asker);
        return { aboutBuilds, given: { treeId: tree.id, leafId: leaf.id, story: storyOutline(leaf, { tree, branch }, leaves, tasks, points),...homeOf(tree), ...(project ? { project } : {}) } };
      }
      const { text: project, aboutBuilds } = await statusOf(ownerId, tree.projectIds ?? [], asker);
      return { aboutBuilds, given: { treeId: tree.id, branchId: branch.id, feature: featureOutline(branch, tree, leaves, points),...homeOf(tree), ...(project ? { project } : {}) } };
    }
    if (conversation?.treeId) {
      const tree = (await db.projects.getTrees()).find((candidate) => candidate.id === conversation.treeId && candidate.ownerId === ownerId);
      if (!tree) return undefined;
      const branches = (await db.projects.getBranches()).filter((branch) => branch.treeId === tree.id);
      const branchIds = new Set(branches.map((branch) => branch.id));
      const leaves = (await db.projects.getLeaves()).filter((leaf) => branchIds.has(leaf.branchId));
      const leafIds = new Set(leaves.map((leaf) => leaf.id));
      const tasks = (await db.projects.getTasks(ownerId)).filter((task) => task.leafId && leafIds.has(task.leafId));
      const { text: project, aboutBuilds } = await statusOf(ownerId, [...new Set([...(conversation.projectId ? [conversation.projectId] : []), ...(tree.projectIds ?? [])])], asker);
      return { aboutBuilds, given: { treeId: tree.id, tree: treeOutline(tree, branches, leaves, tasks, usesPoints(tree, await db.projects.getProjects())),...homeOf(tree), ...(project ? { project } : {}) } };
    }
    if (conversation?.projectId) {
      const project = (await db.projects.getProjects()).find((candidate) => candidate.id === conversation.projectId && candidate.ownerId === ownerId);
      if (!project) return undefined;
      const { text, aboutBuilds } = await statusOf(ownerId, [project.id], asker);
      return {
        aboutBuilds,
        given: {
          projectId: project.id,
          project: `${text}\nIt has no Grove tree yet: a new tree planned in this conversation is linked to it when the person approves the plan.`,
        },
      };
    }
    return undefined;
  };

  return async (ownerId: string, conversationId: string, asker?: Principal): Promise<BoundConversation | undefined> => {
    const conversation = await db.engine.getConversation(ownerId, conversationId);
    const subject = await subjectOf(ownerId, conversation, asker);
    if (!subject || !conversation?.kind) return subject;
    const who = (await db.accounts.getUserById(asker?.id ?? ownerId))?.email || SOMEONE;
    const chat = chatFraming({ kind: conversation.kind, item: conversation.leafId ? 'story' : conversation.branchId ? 'feature' : undefined }, who);
    return chat ? { ...subject, given: { chat, ...subject.given } } : subject;
  };
}

export function conversationBinding(db: BindingSources) {
  const bound = conversationBound(db);
  return async (ownerId: string, conversationId: string, asker?: Principal): Promise<Record<string, string> | undefined> =>
    (await bound(ownerId, conversationId, asker))?.given;
}
