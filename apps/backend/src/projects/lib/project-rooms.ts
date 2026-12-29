import type { Conversation } from '../../engine/index.js';
import type { Tree } from './trees.js';

export interface ProjectRooms {
  general: { id: string; title: string };
  chats: { id: string; title: string; updatedAt?: string | undefined; messageCount: number }[];
}

export interface RoomsSource {
  project: { id: string; ownerId: string };
  general: { id: string; title: string };
  owner: boolean;
  trees: readonly Pick<Tree, 'id' | 'ownerId' | 'projectIds'>[];
  conversations: readonly Pick<Conversation, 'id' | 'ownerId' | 'title' | 'kind' | 'projectId' | 'treeId' | 'messages' | 'updatedAt'>[];
}

export const plansOf = (project: RoomsSource['project'], trees: RoomsSource['trees']): ReadonlySet<string> =>
  new Set(trees.filter((tree) => tree.ownerId === project.ownerId && tree.projectIds?.includes(project.id)).map((tree) => tree.id));

export const inProject = (project: RoomsSource['project'], plans: ReadonlySet<string>, owner: boolean) => (conversation: Pick<Conversation, 'ownerId' | 'projectId' | 'treeId'>): boolean =>
  conversation.ownerId === project.ownerId
    && (conversation.projectId === project.id || (owner && conversation.treeId !== undefined && plans.has(conversation.treeId)));

export function roomsOf({ project, general, owner, trees, conversations }: RoomsSource): ProjectRooms {
  const within = inProject(project, plansOf(project, trees), owner);
  return {
    general,
    chats: conversations
      .filter((conversation) => conversation.id !== general.id && conversation.kind === undefined && within(conversation))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .map((conversation) => ({ id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt, messageCount: conversation.messages.length })),
  };
}
