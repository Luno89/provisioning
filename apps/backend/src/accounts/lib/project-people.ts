import { inviteExpired } from '../../platform/lib/invite-codes.js';
import type { CollaboratorInvite, InviteMetadata, MailMessage, ProjectMember, ProjectShare } from '../../platform/index.js';
import { shareKept } from '../../platform/lib/permissions.js';

export type InvitationState = 'open' | 'used' | 'expired' | 'withdrawn' | 'hub';

export const collaboratorInviteOf = (invite: InviteMetadata): CollaboratorInvite | undefined => {
  const project = invite.project;
  return project && 'instanceId' in project && 'projectId' in project && project.role === 'collaborator' ? project : undefined;
};

export function invitationState(invite: InviteMetadata, now: Date): InvitationState {
  if (!collaboratorInviteOf(invite)) return 'hub';
  if (invite.usedBy) return 'used';
  if (invite.withdrawnAt) return 'withdrawn';
  if (inviteExpired(invite, now)) return 'expired';
  return 'open';
}

const STATE_SAID: Readonly<Record<Exclude<InvitationState, 'open'>, string>> = {
  used: 'This invite has already been used; ask whoever sent it for a new one',
  expired: 'This invite has expired; ask whoever sent it for a new one',
  withdrawn: 'This invite was withdrawn; ask whoever sent it for a new one',
  hub: 'This invite was for the hub, which is gone',
};

const sameAddress = (a: string | undefined, b: string): boolean => a !== undefined && a.trim().toLowerCase() === b.trim().toLowerCase();

export function joinRefusal(invite: InviteMetadata | undefined, email: string, now: Date): string | undefined {
  if (!invite) return 'There is no such invite';
  const state = invitationState(invite, now);
  if (state !== 'open') return STATE_SAID[state];
  if (!sameAddress(invite.email, email)) return `This invite is for ${invite.email ?? 'someone else'}; sign in with that address`;
  return undefined;
}

export interface ProjectPeopleView {
  members: ({ personId: string; email: string; joinedAt: string } & ProjectShare)[];
  invites: { id: string; email: string; createdAt: string; expiresAt: string }[];
}

export function peopleView(members: readonly ProjectMember[], invites: readonly InviteMetadata[], instanceId: string, projectId: string, now: Date): ProjectPeopleView {
  return {
    members: members.filter((member) => member.instanceId === instanceId && member.projectId === projectId)
      .map(memberView),
    invites: invites.filter((invite) => {
      const project = collaboratorInviteOf(invite);
      return project?.instanceId === instanceId && project.projectId === projectId && invitationState(invite, now) === 'open';
    }).map((invite) => ({ id: invite.id, email: invite.email ?? '', createdAt: invite.createdAt, expiresAt: invite.expiresAt ?? '' })),
  };
}

export const memberView = (member: ProjectMember): ProjectPeopleView['members'][number] =>
  ({ personId: member.personId, email: member.email, joinedAt: member.joinedAt, ...shareKept(member) });

export const memberId =(instanceId: string, projectId: string, personId: string): string => `${instanceId}:${projectId}:${personId}`;
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, ' ').slice(0, 120);

export const joinLink = (rootUrl: string, code: string): string =>
  `${rootUrl.replace(/\/+$/, '')}/#/join?code=${encodeURIComponent(code)}`;

export function projectInviteMail(input: { inviterEmail: string; projectName: string; link: string }): MailMessage {
  const project = oneLine(input.projectName);
  return {
    subject: `${input.inviterEmail} invited you to ${project} on Koala`,
    text: [
      `${input.inviterEmail} invited you to the project "${project}" on Koala, as a collaborator, who sees it and works on it with them.`,
      '',
      `Open this link to join: ${input.link}`,
      '',
      'It works only for this email address. If you were not expecting it, you can ignore this email.',
    ].join('\n'),
  };
}

export const removedMail = (projectName: string): MailMessage => ({
  subject: `You were removed from ${oneLine(projectName)} on Koala`,
  text: `You are no longer a collaborator on the project "${oneLine(projectName)}" on Koala; it no longer opens for you.`,
});

export const deletedMail = (projectName: string): MailMessage => ({
  subject: `${oneLine(projectName)} was deleted on Koala`,
  text: `The project "${oneLine(projectName)}" you were a collaborator on was deleted by its owner; it no longer opens for you.`,
});
