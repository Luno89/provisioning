import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import type { Conversation } from '../../engine/index.js';
import type { StoredFiles } from '../../files/index.js';
import { trimmedText } from '../../platform/index.js';
import { approvedDesign, parseShown, withShown, type Design, type DesignVersion, type KeptPage } from '../lib/designs.js';
import type { ProjectsStore } from '../store.js';

export interface DesignBookDeps {
  store: Pick<ProjectsStore, 'getDesigns' | 'saveDesign' | 'getLeaves' | 'getBranches' | 'getTrees'>;
  conversation: (ownerId: string, id: string) => Promise<Conversation | undefined>;
  files: Pick<StoredFiles, 'at'>;
  newId?: () => string;
  now?: () => string;
}

export interface PageShown {
  name: string;
  html: string;
}

export interface StoryDesign {
  title: string;
  option: string;
  pages: PageShown[];
}

export type DesignShown = { ok: true; design: Design } | { ok: false; error: string };

export type DesignFiles = Pick<StoredFiles, 'at'> | { none: string };

export function designBookFor(db: { projects: DesignBookDeps['store']; engine: { getConversation: DesignBookDeps['conversation'] } }, files: DesignFiles): DesignBook {
  return new DesignBook({
    store: db.projects,
    conversation: (ownerId, id) => db.engine.getConversation(ownerId, id),
    files: 'none' in files ? { at: () => { throw new Error(`a design's pages are not kept here: ${files.none}`); } } : files,
  });
}

const KOALA = { kind: 'agent', slug: 'koala' } as const;
const PAGE_TYPE = 'text/html';

const refused = (error: string): DesignShown => ({ ok: false, error });

export class DesignBook {
  constructor(private readonly deps: DesignBookDeps) {}

  private newId(): string {
    return this.deps.newId?.() ?? randomUUID();
  }

  private pagesIn(ownerId: string, projectId: string) {
    return this.deps.files.at(ownerId, { kind: 'design', id: projectId });
  }

  private async holdsStory(ownerId: string, projectId: string, leafId: string): Promise<boolean> {
    const { store } = this.deps;
    const [leaves, branches, trees] = await Promise.all([store.getLeaves(), store.getBranches(), store.getTrees()]);
    const story = leaves.find((leaf) => leaf.id === leafId && leaf.ownerId === ownerId);
    const epic = story && branches.find((branch) => branch.id === story.branchId && branch.ownerId === ownerId);
    return trees.some((tree) => tree.id === epic?.treeId && tree.ownerId === ownerId && tree.projectIds?.includes(projectId) === true);
  }

  async show({ ownerId, conversationId }: { ownerId: string; conversationId: string | undefined }, asked: Readonly<Record<string, unknown>>): Promise<DesignShown> {
    const room = conversationId === undefined ? undefined : await this.deps.conversation(ownerId, conversationId);
    if (!room?.projectId) return refused('This chat belongs to no project, so no design can be shown in it. Show it in one of the project\'s rooms');
    const { projectId } = room;
    const shown = parseShown(asked);
    if ('problem' in shown) return refused(shown.problem);
    const designId = trimmedText(asked.designId);
    const earlier = designId ? (await this.deps.store.getDesigns(ownerId)).find((design) => design.id === designId && design.projectId === projectId) : undefined;
    if (designId && !earlier) return refused(`no such design in this project: ${designId}`);
    const named = trimmedText(asked.leafId);
    if (named && !(await this.holdsStory(ownerId, projectId, named))) return refused(`no such story in this project: ${named}`);
    const leafId = named ?? earlier?.leafId ?? room.leafId;
    const at = this.deps.now?.() ?? new Date().toISOString();
    const base: Design = earlier ?? { id: this.newId(), ownerId, projectId, conversationId: room.id, title: shown.title, options: [], createdAt: at, updatedAt: at };
    const under = this.newId();
    const { design, pages } = withShown({ ...base, conversationId: room.id, title: shown.title, ...(leafId ? { leafId } : {}) }, shown.options, { by: KOALA, at, under });
    const unkept = await this.keep(design, pages);
    if (unkept) return refused(`the design was not kept. ${unkept}`);
    if (await this.deps.store.saveDesign(design, earlier?.updatedAt)) return { ok: true, design };
    await this.pagesIn(ownerId, projectId).remove(`${design.id}/${under}`);
    return refused('this design was changed while this version was being kept, so it was not added. Show it again');
  }

  private async keep(design: Design, pages: readonly KeptPage[]): Promise<string | undefined> {
    const batch = await this.pagesIn(design.ownerId, design.projectId).startBatch({ replace: false });
    for (const { path, html } of pages) {
      const added = await batch.add(path, Readable.from([Buffer.from(html)]), Buffer.byteLength(html), PAGE_TYPE);
      if (added.ok) continue;
      await batch.abandon();
      return added.why;
    }
    const kept = await batch.keep();
    return kept.ok ? undefined : kept.why;
  }

  async pagesOf(design: Design, version: DesignVersion): Promise<PageShown[]> {
    const folder = this.pagesIn(design.ownerId, design.projectId);
    return Promise.all(version.pages.map(async ({ name, path }) => {
      const page = await folder.download(path);
      if (!page.ok) throw new Error(`the page ${name} of “${design.title}” could not be read: ${page.why}`);
      return { name, html: await text(page.value.body) };
    }));
  }

  async approvedFor(ownerId: string, leafId: string): Promise<StoryDesign | undefined> {
    const chosen = approvedDesign(await this.deps.store.getDesigns(ownerId), leafId);
    return chosen && { title: chosen.design.title, option: chosen.option.name, pages: await this.pagesOf(chosen.design, chosen.version) };
  }
}
