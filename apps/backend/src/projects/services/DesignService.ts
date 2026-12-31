import type { ConversationNotice, ConversationNoticeService } from '../../engine/index.js';
import { allowed, projectResource, type Database, type Principal } from '../../platform/index.js';
import { approvalRefused, designStands, NO_SUCH_VERSION, parseChanged, versionOf, withdrawalRefused, type Design, type DesignChoice, type DesignRefusal, type DesignStands, type DesignVersion } from '../lib/designs.js';
import type { Leaf, LeafStatus } from '../lib/leaves.js';
import { placeOf, ROOM_GONE } from '../lib/talk.js';
import type { DesignBook, PageShown } from './DesignBook.js';

export interface DesignServiceDeps {
  db: {
    projects: Pick<Database['projects'], 'getProjects' | 'getLeaves' | 'getDesigns' | 'setDesignApproval'>;
    engine: Pick<Database['engine'], 'getConversation'>;
    accounts: Pick<Database['accounts'], 'getUserById'>;
  };
  book: Pick<DesignBook, 'pagesOf' | 'change'>;
  notices: Pick<ConversationNoticeService, 'postTo'>;
  changed: (ownerId: string) => void;
  now?: () => string;
}

interface OwnedProject {
  id: string;
  ownerId: string;
}

interface DesignPlace {
  room?: string | undefined;
  roomTitle: string;
}

export interface DesignView extends DesignPlace {
  id: string;
  title: string;
  conversationId: string;
  story?: { id: string; title: string; status: LeafStatus } | undefined;
  stands: DesignStands;
  options: { id: string; name: string; versions: { number: number; by: string; at: string; pages: string[] }[] }[];
  approval?: (DesignChoice & { by: string; at: string; canTakeBack: boolean }) | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface WaitingDesign extends DesignPlace {
  designId: string;
  title: string;
  projectId: string;
  project: string;
  since: string;
}

export type DesignOutcome<T> = { ok: true; value: T } | { ok: false; status: DesignRefusal['status'] | 404; error: string };

interface HeldDesign {
  design: Design;
  story: Leaf | undefined;
}

const refused = (status: DesignRefusal['status'] | 404, error: string) => ({ ok: false as const, status, error });

export class DesignService {
  constructor(private readonly deps: DesignServiceDeps) {}

  private async designsOf(ownerId: string): Promise<HeldDesign[]> {
    const { projects } = this.deps.db;
    const [designs, leaves] = await Promise.all([projects.getDesigns(ownerId), projects.getLeaves()]);
    const stories = new Map(leaves.filter((leaf) => leaf.ownerId === ownerId).map((leaf) => [leaf.id, leaf]));
    return designs.map((design) => ({ design, story: design.leafId ? stories.get(design.leafId) : undefined }));
  }

  private async held(project: OwnedProject, designId: string): Promise<HeldDesign | undefined> {
    return (await this.designsOf(project.ownerId)).find(({ design }) => design.id === designId && design.projectId === project.id);
  }

  private async placed(design: Design): Promise<DesignPlace> {
    const conversation = await this.deps.db.engine.getConversation(design.ownerId, design.conversationId);
    if (!conversation) return { roomTitle: ROOM_GONE };
    const { room, title } = placeOf(conversation);
    return { room, roomTitle: title };
  }

  private async emailOf(id: string): Promise<string> {
    return (await this.deps.db.accounts.getUserById(id))?.email ?? 'Someone';
  }

  private async nameOf(author: DesignVersion['by'], viewer: Principal): Promise<string> {
    if (author.kind !== 'person') return 'Koala';
    return author.id === viewer.id ? 'You' : this.emailOf(author.id);
  }

  private async viewOf({ design, story }: HeldDesign, viewer: Principal): Promise<DesignView> {
    const { id, title, conversationId, approval, createdAt, updatedAt } = design;
    const options = await Promise.all(design.options.map(async (option) => ({
      id: option.id,
      name: option.name,
      versions: await Promise.all(option.versions.map(async ({ number, by, at, pages }) => ({ number, by: await this.nameOf(by, viewer), at, pages: pages.map((page) => page.name) }))),
    })));
    return {
      id, title, conversationId, ...await this.placed(design),
      ...(story ? { story: { id: story.id, title: story.title, status: story.status } } : {}),
      stands: designStands(design, story),
      options,
      ...(approval ? { approval: { ...approval, by: await this.nameOf({ kind: 'person', id: approval.by }, viewer), canTakeBack: withdrawalRefused(design, story, viewer.id) === undefined } } : {}),
      createdAt, updatedAt,
    };
  }

  async list(viewer: Principal, project: OwnedProject): Promise<DesignView[]> {
    const held = (await this.designsOf(project.ownerId)).filter(({ design }) => design.projectId === project.id);
    return Promise.all(held.map((one) => this.viewOf(one, viewer)));
  }

  async pages(project: OwnedProject, designId: string, choice: DesignChoice): Promise<DesignOutcome<PageShown[]>> {
    const held = await this.held(project, designId);
    if (!held) return refused(404, 'There is no such design.');
    const chosen = versionOf(held.design, choice);
    return chosen ? { ok: true, value: await this.deps.book.pagesOf(held.design, chosen.version) } : refused(404, NO_SUCH_VERSION);
  }

  async change(viewer: Principal, project: OwnedProject, designId: string, choice: DesignChoice, pages: unknown): Promise<DesignOutcome<{ version: number }>> {
    const held = await this.held(project, designId);
    if (!held) return refused(404, 'There is no such design.');
    const { design, story } = held;
    const chosen = versionOf(design, choice);
    if (!chosen) return refused(400, NO_SUCH_VERSION);
    if (designStands({ leafId: design.leafId }, story) === 'set-aside') return refused(409, 'The story this design was made for is over, so nothing would be built to a new version.');
    const changed = parseChanged(pages, chosen.version);
    if ('problem' in changed) return refused(400, changed.problem);
    const kept = await this.deps.book.change(viewer.id, chosen, changed);
    if (!kept.ok) return refused(kept.status, kept.error);
    await this.tell(design, { key: `design:${design.id}:${choice.optionId}:changed:${kept.version}`, kind: 'design-changed', text: `${await this.emailOf(viewer.id)} changed “${design.title}”, ${chosen.option.name}: ${kept.names.join(', ')}. It is kept as version ${kept.version}, beside every earlier one.` });
    return { ok: true, value: { version: kept.version } };
  }

  async approve(viewer: Principal, project: OwnedProject, designId: string, choice: DesignChoice): Promise<DesignOutcome<{ approved: boolean }>> {
    const { projects } = this.deps.db;
    const held = await this.held(project, designId);
    if (!held) return refused(404, 'There is no such design.');
    const { design, story } = held;
    const refusal = approvalRefused(design, story, choice);
    if (refusal) return refused(refusal.status, refusal.error);
    const at = this.stamp();
    await projects.setDesignApproval(project.ownerId, design.id, { ...choice, by: viewer.id, at });
    const others = design.leafId ? (await projects.getDesigns(project.ownerId)).filter((other) => other.id !== design.id && other.leafId === design.leafId && other.approval) : [];
    for (const other of others) await projects.setDesignApproval(project.ownerId, other.id, undefined);
    const option = versionOf(design, choice)!.option.name;
    await this.tell(design, { key: `design:${design.id}:approved:${at}`, kind: 'design-approved', text: `${await this.emailOf(viewer.id)} approved “${design.title}”, ${option}.${builtTo(story)}` });
    return { ok: true, value: { approved: true } };
  }

  async takeBack(viewer: Principal, project: OwnedProject, designId: string): Promise<DesignOutcome<{ approved: boolean }>> {
    const held = await this.held(project, designId);
    if (!held) return refused(404, 'There is no such design.');
    const { design, story } = held;
    const refusal = withdrawalRefused(design, story, viewer.id);
    if (refusal) return refused(refusal.status, refusal.error);
    await this.deps.db.projects.setDesignApproval(project.ownerId, design.id, undefined);
    await this.tell(design, { key: `design:${design.id}:taken-back:${this.stamp()}`, kind: 'design-taken-back', text: `${await this.emailOf(viewer.id)} took back the approval of “${design.title}”. It waits for a yes again.` });
    return { ok: true, value: { approved: false } };
  }

  async waiting(viewer: Principal): Promise<WaitingDesign[]> {
    const projects = (await this.deps.db.projects.getProjects()).filter((project) => !project.removal && allowed(viewer, 'approve-designs', projectResource(project)));
    const waiting: WaitingDesign[] = [];
    for (const project of projects) {
      if (!project.ownerId) continue;
      for (const { design, story } of await this.designsOf(project.ownerId)) {
        if (design.projectId !== project.id || designStands(design, story) !== 'waiting') continue;
        waiting.push({ designId: design.id, title: design.title, projectId: project.id, project: project.name, ...await this.placed(design), since: design.updatedAt });
      }
    }
    return waiting;
  }

  private stamp(): string {
    return this.deps.now?.() ?? new Date().toISOString();
  }

  private async tell(design: Design, notice: Pick<ConversationNotice, 'key' | 'kind' | 'text'>): Promise<void> {
    await this.deps.notices.postTo(design.ownerId, design.conversationId, { ...notice, refs: { projectId: design.projectId, ...(design.leafId ? { leafId: design.leafId } : {}) }, actions: [] });
    this.deps.changed(design.ownerId);
  }
}

function builtTo(story: Leaf | undefined): string {
  if (!story) return '';
  return story.status === 'pending'
    ? ` Koala builds “${story.title}” to it, and the finished page is checked against it.`
    : ` Koala has already started “${story.title}”; what it makes is checked against this design.`;
}
