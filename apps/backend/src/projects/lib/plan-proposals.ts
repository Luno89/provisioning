import type { PlanProposal } from '@koala/harness-types';
import type { ReleaseWays } from './tree-type-description.js';
import { describeProblem, MAX_TASK_DESCRIPTION, MAX_TASK_ROLE } from './tasks.js';
import { usableServiceName } from '../../infrastructure/lib/service-name.js';
import { claimService } from './service-claim.js';
import { explainJsonError } from '../../platform/lib/json-error.js';
import { e2eRequestOf } from '../../engine/lib/e2e.js';
import type { LeafPlan, LeafPlanMode, NewTreeSpec, Plan, PlanBranch, PlanLeaf, PlanTask, TaskChecks } from '@koala/harness-types';

export type { AdoptedPlan, ItemChange, LeafPlan, LeafPlanMode, NewTreeSpec, Plan, PlanBranch, PlanLeaf, PlanProposal, PlanStatus, PlanTask, StoryEdit, StorySnapshot } from '@koala/harness-types';

export const MAX_PLAN_DOC = 40_000;
export const MAX_BRIEF = 12_000;

export const PLAN_DOC_SECTIONS = [
  { heading: 'Destination', means: 'what the whole tree reaching its end looks like, in a line or two' },
  { heading: 'Not yet specified', means: 'what is in scope but not sharp enough to plan yet, and every fact the plan rests on that nobody has checked' },
  { heading: 'Out of scope', means: 'what this tree deliberately will not do' },
] as const;

const hasSection = (doc: string, heading: string): boolean =>
  new RegExp(`^#{1,3}\\s*${heading}\\s*$`, 'im').test(doc);

export interface PlanWorld {
  treeTypes: readonly string[];
  versions?: Readonly<Record<string, { of: string; choices: readonly string[] } | undefined>> | undefined;
  existingLeafIds: ReadonlySet<string>;
  ownerId?: string | undefined;
  trees?: readonly { id: string; ownerId: string; name: string; serviceName?: string | undefined; projectIds?: string[] | undefined }[] | undefined;
  releasing?: Readonly<Record<string, ReleaseWays | undefined>> | undefined;
}

type Parsed = { plan: Plan } | { problem: string };

const text = (raw: Record<string, unknown>, key: string): string =>
  typeof raw[key] === 'string' ? (raw[key] as string).trim() : '';

const jsonText = (text: string): { value: unknown } | { error: string } => {
  let candidate = text;
  for (;;) {
    try {
      return { value: JSON.parse(candidate) as unknown };
    } catch (err) {
      const shorter = candidate.replace(/[\]}]\s*$/, '');
      if (shorter === candidate || !/[\]}]\s*$/.test(shorter)) return { error: (err as Error).message };
      candidate = shorter;
    }
  }
};

const decoded = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return value;
  const parsed = jsonText(trimmed);
  return 'value' in parsed ? parsed.value : value;
};

const decodeError = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const parsed = jsonText(trimmed);
  return 'error' in parsed ? explainJsonError(trimmed, parsed.error) : undefined;
};

const list = (raw: Record<string, unknown>, key: string): unknown[] => {
  const value = decoded(raw[key]);
  return Array.isArray(value) ? value : [];
};

const notAList = (raw: Record<string, unknown>, key: string): boolean =>
  raw[key] !== undefined && !Array.isArray(decoded(raw[key]));

const names = (raw: Record<string, unknown>, key: string): string[] =>
  list(raw, key).filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim());

const record = (raw: unknown): Record<string, unknown> | undefined => {
  const value = decoded(raw);
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
};

export function cycleIn(edges: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];

  const visit = (node: string): string[] | undefined => {
    if (state.get(node) === 'done') return undefined;
    if (state.get(node) === 'visiting') return [...path.slice(path.indexOf(node)), node];
    state.set(node, 'visiting');
    path.push(node);
    for (const next of edges.get(node) ?? []) {
      if (!edges.has(next)) continue;
      const found = visit(next);
      if (found) return found;
    }
    path.pop();
    state.set(node, 'done');
    return undefined;
  };

  for (const node of edges.keys()) {
    const found = visit(node);
    if (found) return found;
  }
  return undefined;
}

/**
 * The checks a task carries, kept only when they are shaped like checks.
 *
 * A plan's typo must not become a claim's failure: a half-formed check is dropped, and the judge is
 * left with the prose, rather than a check that fails for a reason nobody wrote down.
 */
function parseChecks(raw: unknown): TaskChecks | undefined {
  const checks = record(raw);
  if (!checks) return undefined;

  const command = text(checks, 'command');
  const expects = names(checks, 'expects');
  const fileExists = text(checks, 'fileExists') || text(checks, 'file_exists');
  const contentPath = text(checks, 'contentPath') || text(checks, 'content_path');
  const contentPattern = text(checks, 'contentPattern') || text(checks, 'content_pattern');
  const httpUrl = text(checks, 'httpUrl') || text(checks, 'http_url');
  const httpStatus = Number(checks.httpStatus ?? checks.http_status ?? 0) || undefined;
  const e2e = checks.e2e === undefined ? undefined : e2eRequestOf(checks.e2e);

  const parsed: TaskChecks = {
    ...(command ? { command, ...(expects.length > 0 ? { expects } : {}) } : {}),
    ...(fileExists ? { fileExists } : {}),
    // A pattern with no file to match against, or a file with no pattern, checks nothing.
    ...(contentPath && contentPattern ? { contentPath, contentPattern } : {}),
    ...(httpUrl ? { httpUrl, ...(httpStatus ? { httpStatus } : {}) } : {}),
    ...(e2e ? { e2e } : {}),
  };

  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

export function parseTask(raw: unknown, leafKey: string, index: number): { task: PlanTask } | { problem: string } {
  const task = record(raw);
  if (!task) return { problem: `task ${index + 1} of leaf "${leafKey}" is not an object` };

  const key = text(task, 'key') || `t${index + 1}`;
  const title = text(task, 'title');
  const description = text(task, 'description');
  const role = text(task, 'role');
  const doneMeans = text(task, 'doneMeans') || text(task, 'done_means');
  const problem = describeProblem({ title, doneMeans, description, role, leafId: leafKey });
  if (problem) return { problem: `leaf "${leafKey}", task "${title || key}": ${problem}` };
  if (description.length > MAX_TASK_DESCRIPTION) return { problem: `leaf "${leafKey}", task "${title}": the description has to be under ${MAX_TASK_DESCRIPTION} characters` };
  if (role.length > MAX_TASK_ROLE) return { problem: `leaf "${leafKey}", task "${title}": the role has to be under ${MAX_TASK_ROLE} characters` };

  const checks = parseChecks(task.checks);

  return {
    task: {
      key,
      title,
      description,
      role,
      doneMeans,
      dependsOn: names(task, 'dependsOn').concat(names(task, 'depends_on')),
      ...(checks ? { checks } : {}),
    },
  };
}

export function parseLeaf(raw: unknown, index: number): { leaf: PlanLeaf } | { problem: string } {
  const leaf = record(raw);
  if (!leaf) return { problem: `leaf ${index + 1} is not an object` };

  const title = text(leaf, 'title');
  const key = text(leaf, 'key') || title;
  const body = text(leaf, 'body') || text(leaf, 'goal');
  const brief = text(leaf, 'brief');
  if (!title) return { problem: `leaf ${index + 1} needs a title — the leaf in a few words` };
  if (!body) return { problem: `leaf "${title}" needs a body — the concrete end state a later judge checks: a name, a count, a behaviour you could inspect, not a verb phrase` };
  if (!brief) return { problem: `leaf "${title}" needs a brief — what whoever works it has to know: the approach, the files and services involved, what to watch out for. It is written into leaves/<leaf>.md for the agents that never met you` };
  if (brief.length > MAX_BRIEF) return { problem: `leaf "${title}": the brief has to be under ${MAX_BRIEF} characters` };

  const tasks: PlanTask[] = [];
  for (const [position, entry] of list(leaf, 'tasks').entries()) {
    const parsed = parseTask(entry, key, position);
    if ('problem' in parsed) return parsed;
    tasks.push(parsed.task);
  }

  const taskKeys = new Set<string>();
  for (const task of tasks) {
    if (taskKeys.has(task.key)) return { problem: `leaf "${title}" has two tasks keyed "${task.key}" — give each task its own key` };
    taskKeys.add(task.key);
  }
  for (const task of tasks) {
    const outside = task.dependsOn.filter((dependency) => !taskKeys.has(dependency));
    if (outside.length > 0) {
      return { problem: `leaf "${title}", task "${task.title}" waits on ${outside.join(', ')}, which is not a task of the same leaf. Work under a leaf only waits on work in that leaf; order between leaves belongs on the leaves' dependsOn` };
    }
  }
  const taskCycle = cycleIn(new Map(tasks.map((task) => [task.key, task.dependsOn])));
  if (taskCycle) return { problem: `leaf "${title}" has tasks waiting on each other in a circle: ${taskCycle.join(' → ')}` };

  return { leaf: { key, title, body, brief, dependsOn: names(leaf, 'dependsOn').concat(names(leaf, 'depends_on')), tasks } };
}

export function parsePlan(raw: Record<string, unknown>, world: PlanWorld): Parsed {
  const treeId = text(raw, 'treeId') || text(raw, 'tree_id');
  const treeRaw = record(raw.tree);
  let tree: NewTreeSpec | undefined;

  if (!treeId) {
    if (!treeRaw) return { problem: 'a plan names the tree it grows: treeId for an existing tree, or tree: { name, type, goal } for a new one' };
    const name = text(treeRaw, 'name');
    const type = text(treeRaw, 'type');
    const goal = text(treeRaw, 'goal');
    if (!name) return { problem: 'a new tree needs a name' };
    if (!world.treeTypes.includes(type)) {
      return { problem: `a new tree needs a type this person has: ${world.treeTypes.join(', ') || '(none are set up)'}${type ? ` — "${type}" is not one of them` : ''}` };
    }
    const versions = world.versions?.[type];
    const version = typeof treeRaw.version === 'number' ? String(treeRaw.version) : text(treeRaw, 'version');
    if (version && !versions) return { problem: `the ${type} type has no versions to choose from; leave version out` };
    if (version && versions && !versions.choices.includes(version)) {
      return { problem: `${versions.of} ${version} is not offered by the ${type} type; choose ${versions.choices.join(' or ')}, or leave version out for the default` };
    }
    const ways = world.releasing?.[type];
    const releaseRaw = record(treeRaw.release);
    let release: NewTreeSpec['release'];
    if (releaseRaw) {
      const agent = text(releaseRaw, 'agent');
      const way = ways?.others.find((entry) => entry.slug === agent);
      if (ways && agent !== ways.own.slug && !way) {
        return { problem: ways.others.length
          ? `a ${type} tree is released by ${ways.own.slug} unless the plan chooses ${ways.others.map((entry) => entry.slug).join(' or ')}; "${agent}" is none of them`
          : `a ${type} tree has only one way to be released; leave release out` };
      }
      if (!ways) return { problem: `how a ${type} tree is released cannot be chosen here; leave release out` };
      if (way) release = { agent: way.slug, ...(way.app ? { app: way.app } : {}) };
    }
    const startsFrom = text(treeRaw, 'startsFrom') || text(treeRaw, 'starts_from');
    if (startsFrom && startsFrom !== 'client-database') return { problem: 'startsFrom is client-database, or left out for a project that starts from the starter' };
    if (startsFrom && !ways?.restores) return { problem: `a ${type} tree cannot start from a client's database; leave startsFrom out` };
    const declared = treeRaw.serviceName;
    const serviceName = usableServiceName(declared);
    if (declared !== undefined && declared !== '' && !serviceName) {
      return { problem: 'a serviceName is a short name for the service this tree produces — one to three words, like weather or github-api' };
    }
    const claim = serviceName && world.ownerId
      ? claimService(serviceName, { id: '', ownerId: world.ownerId, name }, world.trees ?? [])
      : {};
    tree = {
      name,
      type,
      ...(version ? { version } : {}),
      ...(goal ? { goal } : {}),
      ...(serviceName ? { serviceName } : {}),
      ...(release ? { release } : {}),
      ...(startsFrom ? { startsFrom: 'client-database' as const } : {}),
      ...(claim.ownedBy ? { joins: { treeId: claim.ownedBy.treeId, treeName: claim.ownedBy.treeName, ...(claim.ownedBy.projectId ? { projectId: claim.ownedBy.projectId } : {}) } } : {}),
    };
  }

  const planDoc = text(raw, 'planDoc') || text(raw, 'plan_doc');
  if (!planDoc) return { problem: 'a plan needs a planDoc — the markdown that becomes PLAN.md: the destination, the approach, what is not yet specified and what is out of scope' };
  if (planDoc.length > MAX_PLAN_DOC) return { problem: `the planDoc has to be under ${MAX_PLAN_DOC} characters` };
  const missing = PLAN_DOC_SECTIONS.filter((section) => !hasSection(planDoc, section.heading));
  if (missing.length > 0) {
    return { problem: `the planDoc is missing ${missing.map((section) => `"## ${section.heading}" (${section.means})`).join(' and ')}. Write "None" under a heading that has nothing to say` };
  }

  if (notAList(raw, 'branches')) {
    const why = decodeError(raw.branches);
    return { problem: `branches has to be a list of { title, leaves } objects — it arrived as text that does not read as JSON${why ? `: ${why}` : ''}. Fix that one place, and send branches as a JSON array rather than a string` };
  }

  const branches: PlanBranch[] = [];
  for (const [position, entry] of list(raw, 'branches').entries()) {
    const branch = record(entry);
    const title = branch ? text(branch, 'title') : '';
    if (!branch || !title) return { problem: `branch ${position + 1} needs a title — the direction in one line` };
    const leaves: PlanLeaf[] = [];
    for (const [index, leafEntry] of list(branch, 'leaves').entries()) {
      const parsed = parseLeaf(leafEntry, index);
      if ('problem' in parsed) return parsed;
      leaves.push(parsed.leaf);
    }
    branches.push({ title, leaves });
  }
  if (branches.length === 0) return { problem: 'a plan needs at least one branch — a direction the goal breaks into' };

  const allLeaves = branches.flatMap((branch) => branch.leaves);
  const leafKeys = new Set<string>();
  for (const leaf of allLeaves) {
    if (leafKeys.has(leaf.key)) return { problem: `two leaves are keyed "${leaf.key}" — give each leaf its own key so dependencies are unambiguous` };
    leafKeys.add(leaf.key);
  }
  for (const leaf of allLeaves) {
    const unknown = leaf.dependsOn.filter((dependency) => !leafKeys.has(dependency) && !world.existingLeafIds.has(dependency));
    if (unknown.length > 0) return { problem: `leaf "${leaf.title}" waits on ${unknown.join(', ')}, which is neither a leaf of this plan nor a leaf of the tree` };
  }
  const leafCycle = cycleIn(new Map(allLeaves.map((leaf) => [leaf.key, leaf.dependsOn])));
  if (leafCycle) return { problem: `leaves wait on each other in a circle: ${leafCycle.join(' → ')}` };

  return { plan: { ...(treeId ? { treeId } : {}), ...(tree ? { tree } : {}), planDoc, branches } };
}

export function planSummary(plan: Plan): string {
  const leaves = plan.branches.flatMap((branch) => branch.leaves);
  const tasks = leaves.reduce((sum, leaf) => sum + leaf.tasks.length, 0);
  const where = plan.tree ? `a new ${plan.tree.type} tree "${plan.tree.name}"` : `tree ${plan.treeId}`;
  return `${plan.branches.length} branch${plan.branches.length === 1 ? '' : 'es'}, ${leaves.length} lea${leaves.length === 1 ? 'f' : 'ves'}, ${tasks} task${tasks === 1 ? '' : 's'} for ${where}`;
}

export interface LeafPlanWorld {
  treeId: string;
  leafId: string;
  leafTitle: string;
  leafBody: string;
}

export function parseLeafPlan(raw: Record<string, unknown>, world: LeafPlanWorld): { plan: LeafPlan } | { problem: string } {
  const mode = text(raw, 'mode') as LeafPlanMode;
  if (mode !== 'replan' && mode !== 'breakdown') return { problem: "mode is 'replan' (the leaf failed and needs a new angle) or 'breakdown' (the leaf has no tasks yet)" };
  const why = text(raw, 'why');
  if (!why) return { problem: 'a leaf plan needs a why — for a replan, what the failure showed and why these tasks will get past it; for a breakdown, how the tasks reach the goal' };
  const body = text(raw, 'body') || text(raw, 'goal');

  const parsed = parseLeaf({ key: world.leafId, title: world.leafTitle, body: body || world.leafBody, brief: raw.brief, tasks: raw.tasks }, 0);
  if ('problem' in parsed) return parsed;
  if (parsed.leaf.tasks.length === 0) return { problem: 'a leaf plan needs at least one task — that is what gets worked next' };

  return {
    plan: {
      treeId: world.treeId,
      leafId: world.leafId,
      leafTitle: world.leafTitle,
      mode,
      why,
      ...(body && body !== world.leafBody ? { body } : {}),
      brief: parsed.leaf.brief,
      tasks: parsed.leaf.tasks,
    },
  };
}

export const treesOfPlan = (proposal: Pick<PlanProposal, 'leafPlan' | 'change' | 'plan' | 'adopted'>): string[] =>
  [proposal.leafPlan?.treeId, proposal.change?.treeId, proposal.plan?.treeId, proposal.adopted?.treeId].filter((id): id is string => id !== undefined);

