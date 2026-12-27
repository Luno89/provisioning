import type { InviteMetadata, ProjectShare, Share, SharedThing, ShareKey } from '../../platform/index.js';
import { shareKept } from '../../platform/lib/permissions.js';
import { sharedInviteOf } from '../../platform/lib/shared-invites.js';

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

export const appThing = (app: string): SharedThing => ({ kind: 'app', id: app });

export const shareOf = (invite: InviteMetadata, personId: string, at: string): Share | undefined => {
  const shared = sharedInviteOf(invite);
  if (!shared) return undefined;
  const key: ShareKey = { instanceId: shared.instanceId, to: { kind: shared.to.kind, id: shared.to.id }, personId };
  return { id: shareId(key), ...key, to: shared.to, ownerId: invite.createdBy, email: invite.email ?? '', joinedAt: at, ...(shared.as ? { as: shared.as } : {}) };
};

export const shareFromMember = (member: ProjectMemberBefore): Share => {
  const key: ShareKey = { instanceId: member.instanceId, to: projectThing(member.projectId), personId: member.personId };
  return { id: shareId(key), ...key, to: { ...key.to, name: member.projectName }, ownerId: member.ownerId, email: member.email, joinedAt: member.joinedAt, ...shareKept(member) };
};
