import type { AppInvite, CollaboratorInvite, InviteMetadata, SharedThing } from './types.js';

export const collaboratorInviteOf = (invite: InviteMetadata): CollaboratorInvite | undefined => {
  const project = invite.project;
  return project && 'instanceId' in project && 'projectId' in project && project.role === 'collaborator' ? project : undefined;
};

export const appInviteOf = (invite: InviteMetadata): AppInvite | undefined => invite.app;

export interface SharedInvite {
  instanceId: string;
  to: SharedThing & { name: string };
  as?: string | undefined;
}

export function sharedInviteOf(invite: InviteMetadata): SharedInvite | undefined {
  const project = collaboratorInviteOf(invite);
  if (project) return { instanceId: project.instanceId, to: { kind: 'project', id: project.projectId, name: project.name }, ...(project.as ? { as: project.as } : {}) };
  const app = appInviteOf(invite);
  return app ? { instanceId: app.instanceId, to: { kind: 'app', id: app.app, name: app.name }, as: app.as } : undefined;
}

export interface PeopleChange {
  instanceId: string;
  projectId?: string | undefined;
  app?: string | undefined;
  people: readonly string[];
}

export const changeOn = (instanceId: string, to: SharedThing, people: readonly string[]): PeopleChange =>
  (to.kind === 'project' ? { instanceId, projectId: to.id, people } : { instanceId, app: to.id, people });

export const joinedBy = (invite: InviteMetadata, personId: string): PeopleChange | undefined => {
  const shared = sharedInviteOf(invite);
  return shared ? changeOn(shared.instanceId, shared.to, [personId]) : undefined;
};
