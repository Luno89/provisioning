import { inviteExpired } from '../../platform/lib/invite-codes.js';
import type { CollaboratorInvite, InviteMetadata, MailMessage, ProjectShare, Share } from '../../platform/index.js';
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

export function peopleView(members: readonly Share[], invites: readonly InviteMetadata[], instanceId: string, projectId: string, now: Date): ProjectPeopleView {
  return {
    members: members.filter((member) => member.instanceId === instanceId && member.to.kind === 'project' && member.to.id === projectId)
      .map(memberView),
    invites: openInvitesOn(invites, instanceId, now).filter(({ project }) => project.projectId === projectId).map(({ invite }) => inviteView(invite)),
  };
}

const openInvitesOn = (invites: readonly InviteMetadata[], instanceId: string, now: Date): { invite: InviteMetadata; project: CollaboratorInvite }[] =>
  invites.flatMap((invite) => {
    const project = collaboratorInviteOf(invite);
    return project?.instanceId === instanceId && invitationState(invite, now) === 'open' ? [{ invite, project }] : [];
  });

const inviteView = (invite: InviteMetadata): ProjectPeopleView['invites'][number] =>
  ({ id: invite.id, email: invite.email ?? '', createdAt: invite.createdAt, expiresAt: invite.expiresAt ?? '' });

export const memberView = (member: Share): ProjectPeopleView['members'][number] =>
  ({ personId: member.personId, email: member.email, joinedAt: member.joinedAt, ...shareKept(member) });

export interface AppOnKoala {
  app: string;
  name: string;
  projectId: string;
  as: string;
  address?: string | undefined;
}

export interface KoalaPeopleView {
  people: {
    personId: string;
    email: string;
    projects: ({ projectId: string; name: string; joinedAt: string } & ProjectShare)[];
    apps: { app: string; name: string; projectId: string; as: string }[];
  }[];
  invites: (ProjectPeopleView['invites'][number] & { projectId: string; projectName: string })[];
}

export function koalaPeopleView(shares: readonly Share[], apps: readonly AppOnKoala[], invites: readonly InviteMetadata[], instanceId: string, now: Date): KoalaPeopleView {
  const people = new Map<string, KoalaPeopleView['people'][number]>();
  for (const share of shares.filter((held) => held.instanceId === instanceId)) {
    const person = people.get(share.personId) ?? { personId: share.personId, email: share.email, projects: [], apps: [] };
    person.projects.push({ projectId: share.to.id, name: share.to.name, joinedAt: share.joinedAt, ...shareKept(share) });
    person.apps.push(...apps.filter((app) => app.projectId === share.to.id).map(({ app, name, projectId, as }) => ({ app, name, projectId, as })));
    people.set(share.personId, person);
  }
  return {
    people: [...people.values()],
    invites: openInvitesOn(invites, instanceId, now).map(({ invite, project }) => ({ ...inviteView(invite), projectId: project.projectId, projectName: project.name })),
  };
}

export interface SharedWithPerson {
  projects: { instanceId: string; projectId: string; name: string; ownerEmail: string }[];
  apps: { instanceId: string; app: string; name: string; address?: string | undefined; ownerEmail: string }[];
}

export function sharedWithView(shares: readonly Share[], appsOn: ReadonlyMap<string, readonly AppOnKoala[]>, emailOf: ReadonlyMap<string, string>): SharedWithPerson {
  const ownerEmail = (share: Share): string => emailOf.get(share.ownerId) ?? 'someone whose account is gone';
  return {
    projects: shares.map((share) => ({ instanceId: share.instanceId, projectId: share.to.id, name: share.to.name, ownerEmail: ownerEmail(share) })),
    apps: shares.flatMap((share) => (appsOn.get(share.instanceId) ?? []).filter((app) => app.projectId === share.to.id)
      .map(({ app, name, address }) => ({ instanceId: share.instanceId, app, name, ...(address ? { address } : {}), ownerEmail: ownerEmail(share) }))),
  };
}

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

const listed = (names: readonly string[]): string => {
  const sorted = names.map(oneLine).sort((a, b) => a.localeCompare(b));
  return sorted.length > 1 ? `${sorted.slice(0, -1).join(', ')} and ${sorted.at(-1)!}` : sorted.join('');
};

export const removedEverywhereMail = (ownerEmail: string, names: readonly string[]): MailMessage => ({
  subject: `You were removed from ${oneLine(ownerEmail)}'s Koala`,
  text: `You are no longer on ${listed(names)} on ${oneLine(ownerEmail)}'s Koala; ${names.length > 1 ? 'they no longer open' : 'it no longer opens'} for you.`,
});

export const deletedMail =(projectName: string): MailMessage => ({
  subject: `${oneLine(projectName)} was deleted on Koala`,
  text: `The project "${oneLine(projectName)}" you were a collaborator on was deleted by its owner; it no longer opens for you.`,
});
