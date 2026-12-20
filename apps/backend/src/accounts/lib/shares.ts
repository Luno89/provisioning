import type { InviteMetadata, ProjectShare, Share, SharedThing, ShareKey } from '../../platform/index.js';
import { shareKept } from '../../platform/lib/permissions.js';
import { collaboratorInviteOf } from './project-people.js';

export interface ProjectMemberBefore extends ProjectShare {
  id: string;
  instanceId: string;
  projectId: string;
  projectName: string;
  ownerId: string;
  personId: string;
  email: string;
  joinedAt: string;
}

export const shareId = (key: ShareKey): string => `${key.instanceId}:${key.to.kind}:${key.to.id}:${key.personId}`;

export const projectThing = (projectId: string): SharedThing => ({ kind: 'project', id: projectId });

export const sameThing = (a: SharedThing, b: SharedThing): boolean => a.kind === b.kind && a.id === b.id;

export const shareOf = (invite: InviteMetadata, personId: string, at: string): Share | undefined => {
  const project = collaboratorInviteOf(invite);
  if (!project) return undefined;
  const key: ShareKey = { instanceId: project.instanceId, to: projectThing(project.projectId), personId };
  return { id: shareId(key), ...key, to: { ...key.to, name: project.name }, ownerId: invite.createdBy, email: invite.email ?? '', joinedAt: at };
};

export const shareFromMember = (member: ProjectMemberBefore): Share => {
  const key: ShareKey = { instanceId: member.instanceId, to: projectThing(member.projectId), personId: member.personId };
  return { id: shareId(key), ...key, to: { ...key.to, name: member.projectName }, ownerId: member.ownerId, email: member.email, joinedAt: member.joinedAt, ...shareKept(member) };
};
