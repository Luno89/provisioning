import { randomUUID } from 'node:crypto';
import { trimmedText } from '../../platform/index.js';
import type { Branch, Leaf } from '../lib/leaves.js';
import { isPoints, NOT_POINTS, usesPoints } from '../lib/points.js';
import { MAX_TITLE } from '../lib/tasks.js';
import type { ProjectsStore } from '../store.js';

export type GroveItemStore = Pick<ProjectsStore, 'getProjects' | 'getTrees' | 'getBranches' | 'saveBranch' | 'getLeaves' | 'saveLeaf' | 'setLeafPoints' | 'saveProjectInfo'>;

export type ItemOutcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409; error: string };

const MAX_STORY_GOAL = 4_000;

const refused = (status: 400 | 404 | 409, error: string) => ({ ok: false as const, status, error });

const nameFrom = (asked: unknown, what: 'epic' | 'story'): { title: string } | { problem: string } => {
  const title = trimmedText(asked);
  if (!title) return { problem: `Give the ${what} a name.` };
  return title.length > MAX_TITLE ? { problem: `A name has at most ${MAX_TITLE} characters.` } : { title };
};

export class GroveItemService {
  constructor(private readonly deps: { store: GroveItemStore; newId?: () => string; now?: () => string }) {}

  private stamped(): { id: string; createdAt: string; updatedAt: string } {
    const at = this.deps.now?.() ?? new Date().toISOString();
    return { id: this.deps.newId?.() ?? randomUUID(), createdAt: at, updatedAt: at };
  }

  async addEpic(ownerId: string, treeId: string, asked: { title?: unknown }): Promise<ItemOutcome<Branch>> {
    const tree = (await this.deps.store.getTrees()).find((held) => held.id === treeId && held.ownerId === ownerId);
    if (!tree) return refused(404, 'There is no such plan.');
    const named = nameFrom(asked.title, 'epic');
    if ('problem' in named) return refused(400, named.problem);
    const epic: Branch = { ...this.stamped(), ownerId, treeId: tree.id, title: named.title };
    await this.deps.store.saveBranch(epic);
    return { ok: true, value: epic };
  }

  async addStory(ownerId: string, epicId: string, asked: { title?: unknown; body?: unknown }): Promise<ItemOutcome<Leaf>> {
    const epic = (await this.deps.store.getBranches()).find((held) => held.id === epicId && held.ownerId === ownerId);
    if (!epic) return refused(404, 'There is no such epic.');
    const named = nameFrom(asked.title, 'story');
    if ('problem' in named) return refused(400, named.problem);
    const body = trimmedText(asked.body);
    if (body && body.length > MAX_STORY_GOAL) return refused(400, `A goal has at most ${MAX_STORY_GOAL} characters.`);
    const story: Leaf = { ...this.stamped(), ownerId, branchId: epic.id, title: named.title, ...(body ? { body } : {}), status: 'pending' };
    await this.deps.store.saveLeaf(story);
    return { ok: true, value: story };
  }

  async setPoints(ownerId: string, storyId: string, points: unknown): Promise<ItemOutcome<{ points: number | null }>> {
    const none = refused(404, 'There is no such story.');
    const story = (await this.deps.store.getLeaves()).find((held) => held.id === storyId && held.ownerId === ownerId);
    const epic = story && (await this.deps.store.getBranches()).find((held) => held.id === story.branchId && held.ownerId === ownerId);
    const tree = epic && (await this.deps.store.getTrees()).find((held) => held.id === epic.treeId && held.ownerId === ownerId);
    if (!tree) return none;
    if (points !== null && !isPoints(points)) return refused(400, NOT_POINTS);
    if (!usesPoints(tree, await this.deps.store.getProjects())) return refused(409, 'This project uses no points. Turn them on first.');
    return (await this.deps.store.setLeafPoints(ownerId, storyId, points ?? undefined)) ? { ok: true, value: { points } } : none;
  }

  async turnPoints(projectId: string, on: unknown): Promise<ItemOutcome<{ on: boolean }>> {
    if (typeof on !== 'boolean') return refused(400, 'Say whether points are on: true or false.');
    await this.deps.store.saveProjectInfo({ id: projectId, usesPoints: on });
    return { ok: true, value: { on } };
  }
}
