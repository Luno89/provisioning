import { peopleIn } from '../../engine/index.js';
import { allowed, projectResource, PROJECT_ASKS, type Database, type Principal } from '../../platform/index.js';
import { keptIn, namingIn, searchIn, talkIn, type FoundInTalk, type KeptFromTalk, type NamedMessage, type Talk, type TalkSource } from '../lib/talk.js';

export interface TalkServiceDeps {
  db: {
    projects: Pick<Database['projects'], 'getProjects' | 'getTrees'>;
    engine: Pick<Database['engine'], 'getConversations' | 'getRoomReads'>;
    accounts: Pick<Database['accounts'], 'getUserById'>;
    memory: Pick<Database['memory'], 'getMemories'>;
  };
}

export class TalkService {
  constructor(private readonly deps: TalkServiceDeps) {}

  private async sources(viewer: Principal): Promise<TalkSource[]> {
    const { db } = this.deps;
    const account = await db.accounts.getUserById(viewer.id);
    if (!account) throw new Error(`${viewer.id} has no account on this Koala, so what they have not read cannot be told.`);
    const [projects, trees, conversations, reads] = await Promise.all([db.projects.getProjects(), db.projects.getTrees(), db.engine.getConversations(), db.engine.getRoomReads(viewer.id)]);
    const seen = projects.flatMap((project) => {
      const { id, name, ownerId } = project;
      return ownerId && !project.removal && allowed(viewer, 'see', projectResource(project))
        ? [{ project: { id, name, ownerId }, seesBuilds: allowed(viewer, PROJECT_ASKS.readBuilds, projectResource(project)) }]
        : [];
    });
    const emails: Record<string, string> = {};
    for (const id of new Set([...seen.map(({ project }) => project.ownerId), ...conversations.flatMap((conversation) => peopleIn(conversation.messages))])) {
      const person = await db.accounts.getUserById(id);
      if (person) emails[id] = person.email;
    }
    return seen.map(({ project, seesBuilds }) => ({
      project,
      reader: { id: viewer.id, email: account.email, owner: project.ownerId === viewer.id, seesBuilds },
      trees,
      conversations,
      reads,
      emails,
    }));
  }

  async talk(viewer: Principal): Promise<Talk> {
    return { projects: (await this.sources(viewer)).map(talkIn) };
  }

  private async sourceOf(viewer: Principal, projectId: string): Promise<TalkSource> {
    const source = (await this.sources(viewer)).find(({ project }) => project.id === projectId);
    if (!source) throw new Error(`The talk of project ${projectId} cannot be read while the project is being deleted.`);
    return source;
  }

  async kept(viewer: Principal, projectId: string): Promise<KeptFromTalk[]> {
    const source = await this.sourceOf(viewer, projectId);
    return keptIn(source, await this.deps.db.memory.getMemories(source.project.ownerId));
  }

  async search(viewer: Principal, projectId: string, words: string): Promise<FoundInTalk> {
    return searchIn(await this.sourceOf(viewer, projectId), words);
  }

  async naming(viewer: Principal): Promise<NamedMessage[]> {
    return (await this.sources(viewer)).flatMap(namingIn);
  }
}
