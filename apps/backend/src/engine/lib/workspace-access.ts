import type { ProjectRepoService } from '../../projects/index.js';

export type RepoDocuments = Pick<ProjectRepoService, 'pushDocuments' | 'pullDocuments' | 'mergeDocuments' | 'pushBranch' | 'pullBranch' | 'deleteBranch'>;

type Asked<K extends keyof RepoDocuments> = Parameters<RepoDocuments[K]>[0];

export const documentReposOf = (repos: RepoDocuments) => ({
  push: (request: Asked<'pushDocuments'>) => repos.pushDocuments(request),
  pull: (request: Asked<'pullDocuments'>) => repos.pullDocuments(request),
  merge: (request: Asked<'mergeDocuments'>) => repos.mergeDocuments(request),
  pushBranch: (request: Asked<'pushBranch'>) => repos.pushBranch(request),
  pullBranch: (request: Asked<'pullBranch'>) => repos.pullBranch(request),
  deleteBranch: (request: Asked<'deleteBranch'>) => repos.deleteBranch(request),
});

export interface ConversationStates { state(conversationId: string): Promise<'none' | 'running' | 'parked'> }

export interface ConversationConclusions { conclude(ownerId: string, place: { kind: 'conversation'; id: string }): Promise<unknown> }

export const conversationWorkspacesOf = (conclusions: ConversationConclusions, states: ConversationStates | undefined) => ({
  conclude: (ownerId: string, conversationId: string) => conclusions.conclude(ownerId, { kind: 'conversation', id: conversationId }),
  ...(states ? { state: (conversationId: string) => states.state(conversationId) } : {}),
});
