import { conversationReach } from '../../engine/index.js';
import { fieldsOf, type Database, type Principal, type ProjectMetadata } from '../../platform/index.js';
import { reachOf } from '../lib/project-reach.js';

export const PROJECT_OPEN = 'project-open';
export const PROJECT_LEFT = 'project-left';
export const SAY_TYPING = 'say-typing';
export const HERE_CHANGED = 'here-changed';
export const TYPING = 'typing';
export const ROOM_DENIED = 'room-denied';

export interface TypingIn {
  conversationId: string;
  personId: string;
  email: string;
}

export interface TypingSaid {
  projectId: string;
  typing: TypingIn[];
}

export interface PresentPage {
  id: string;
  email: string;
  principal: () => Principal | undefined;
  on: (event: string, heard: (said: unknown) => void) => void;
  say: (event: string, said: unknown) => void;
  cutOff: () => void;
}

export interface PageFollowed {
  renewed(): void;
  closed(): void;
  settled(): Promise<void>;
}

export interface ProjectPlace {
  projectId: string;
  ownerId: string;
}

export interface ProjectPresenceDeps {
  db: {
    projects: Pick<Database['projects'], 'getProjects' | 'markVisit'>;
    engine: Pick<Database['engine'], 'getConversations'>;
  };
  tell: (place: ProjectPlace, event: string, said: unknown) => void;
  now?: (() => Date) | undefined;
}

interface OpenPage {
  personId: string;
  email: string;
  open?: ProjectPlace | undefined;
  typing?: (ProjectPlace & { conversationId: string }) | undefined;
}

export class ProjectPresence {
  private readonly pages = new Map<string, OpenPage>();
  private readonly now: () => Date;

  constructor(private readonly deps: ProjectPresenceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  here(projectId: string): ReadonlySet<string> {
    return new Set([...this.pages.values()].filter((page) => page.open?.projectId === projectId).map((page) => page.personId));
  }

  page(from: PresentPage): PageFollowed {
    let turn = Promise.resolve();
    const inTurn = (what: string, act: () => Promise<void>): void => {
      turn = turn.then(act).catch((err: Error) => {
        console.warn(`[presence] a page's ${what} could not be followed (${err.message}); it is cut off, connects again by itself and says what it has open`);
        from.cutOff();
      });
    };
    from.on(PROJECT_OPEN, (said) => { inTurn(PROJECT_OPEN, () => this.opened(from, fieldsOf(said).projectId)); });
    from.on(PROJECT_LEFT, () => { inTurn(PROJECT_LEFT, () => this.left(from.id)); });
    from.on(SAY_TYPING, (said) => {
      const { conversationId, typing } = fieldsOf(said);
      inTurn(SAY_TYPING, () => (typing === true ? this.types(from, conversationId) : this.stopsTypingIn(from.id, conversationId)));
    });
    return {
      renewed: () => { inTurn('renewed session', () => this.stillAllowed(from)); },
      closed: () => { inTurn('closed page', () => this.gone(from.id)); },
      settled: () => turn,
    };
  }

  private async project(projectId: unknown): Promise<ProjectMetadata | undefined> {
    return (await this.deps.db.projects.getProjects()).find((held) => held.id === projectId && !held.removal);
  }

  private pageOf(from: PresentPage, person: Principal): OpenPage {
    const page = this.pages.get(from.id) ?? { personId: person.id, email: from.email };
    this.pages.set(from.id, page);
    return page;
  }

  private typingIn(projectId: string): TypingSaid {
    const typing = new Map<string, TypingIn>();
    for (const { personId, email, typing: at } of this.pages.values()) {
      if (at?.projectId === projectId) typing.set(JSON.stringify([personId, at.conversationId]), { conversationId: at.conversationId, personId, email });
    }
    return { projectId, typing: [...typing.values()] };
  }

  private async opened(from: PresentPage, projectId: unknown): Promise<void> {
    const person = from.principal();
    const reached = person ? reachOf(await this.project(projectId), person, 'see') : undefined;
    if (!person || !reached?.ok) return from.say(ROOM_DENIED, { id: projectId });
    const place = { projectId: reached.project.id, ownerId: reached.project.ownerId };
    const page = this.pageOf(from, person);
    from.say(TYPING, this.typingIn(place.projectId));
    if (page.open?.projectId === place.projectId) return;
    await this.left(from.id);
    const alreadyHere = this.here(place.projectId).has(person.id);
    page.open = place;
    if (!alreadyHere) await this.visited(place, person.id);
  }

  private async left(pageId: string): Promise<void> {
    const page = this.pages.get(pageId);
    const place = page?.open;
    if (!page || !place) return;
    page.open = undefined;
    if (!this.here(place.projectId).has(page.personId)) await this.visited(place, page.personId);
  }

  private async visited(place: ProjectPlace, personId: string): Promise<void> {
    try {
      if (await this.project(place.projectId)) await this.deps.db.projects.markVisit({ projectId: place.projectId, personId, at: this.now().toISOString() });
    } finally {
      this.deps.tell(place, HERE_CHANGED, { projectId: place.projectId });
    }
  }

  private async mayWriteIn(person: Principal, conversationId: unknown): Promise<(ProjectPlace & { conversationId: string }) | undefined> {
    if (typeof conversationId !== 'string') return undefined;
    const [conversations, projects] = await Promise.all([this.deps.db.engine.getConversations(), this.deps.db.projects.getProjects()]);
    const reached = conversationReach(conversations, projects, person, conversationId, 'message');
    const project = 'found' in reached ? projects.find((held) => held.id === reached.found.projectId && !held.removal) : undefined;
    return project?.ownerId ? { projectId: project.id, ownerId: project.ownerId, conversationId } : undefined;
  }

  private async types(from: PresentPage, conversationId: unknown): Promise<void> {
    const person = from.principal();
    const place = person ? await this.mayWriteIn(person, conversationId) : undefined;
    if (!person || !place) return from.say(ROOM_DENIED, { id: conversationId });
    const page = this.pageOf(from, person);
    if (page.typing?.conversationId === place.conversationId) return;
    this.stopTyping(page);
    page.typing = place;
    this.deps.tell(place, TYPING, this.typingIn(place.projectId));
  }

  private stopTyping(page: OpenPage): void {
    const was = page.typing;
    if (!was) return;
    page.typing = undefined;
    this.deps.tell({ projectId: was.projectId, ownerId: was.ownerId }, TYPING, this.typingIn(was.projectId));
  }

  private async stopsTypingIn(pageId: string, conversationId: unknown): Promise<void> {
    const page = this.pages.get(pageId);
    if (page?.typing && page.typing.conversationId === conversationId) this.stopTyping(page);
  }

  private async stillAllowed(from: PresentPage): Promise<void> {
    const page = this.pages.get(from.id);
    const person = from.principal();
    if (!page) return;
    if (page.typing && !(person && await this.mayWriteIn(person, page.typing.conversationId))) this.stopTyping(page);
    if (page.open && !(person && reachOf(await this.project(page.open.projectId), person, 'see').ok)) await this.left(from.id);
  }

  private async gone(pageId: string): Promise<void> {
    const page = this.pages.get(pageId);
    if (!page) return;
    this.stopTyping(page);
    try {
      await this.left(pageId);
    } finally {
      this.pages.delete(pageId);
    }
  }
}
