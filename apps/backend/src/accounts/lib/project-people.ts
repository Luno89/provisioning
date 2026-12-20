import { inviteExpired } from '../../platform/lib/invite-codes.js';
import type { AppInvite, CollaboratorInvite, InviteMetadata, MailMessage, ProjectShare, Share, SharedThing } from '../../platform/index.js';
import { appRoleOf, shareKept } from '../../platform/lib/permissions.js';

export type InvitationState = 'open' | 'used' | 'expired' | 'withdrawn' | 'hub';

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
  if (project) return { instanceId: project.instanceId, to: { kind: 'project', id: project.projectId, name: project.name } };
  const app = appInviteOf(invite);
  return app ? { instanceId: app.instanceId, to: { kind: 'app', id: app.app, name: app.name }, as: app.as } : undefined;
}

export function invitationState(invite: InviteMetadata, now: Date): InvitationState {
  if (!sharedInviteOf(invite)) return 'hub';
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

const openAppInvitesOn = (invites: readonly InviteMetadata[], instanceId: string, now: Date): { invite: InviteMetadata; app: AppInvite }[] =>
  invites.flatMap((invite) => {
    const app = appInviteOf(invite);
    return app?.instanceId === instanceId && invitationState(invite, now) === 'open' ? [{ invite, app }] : [];
  });

export const waitingOn = (invites: readonly InviteMetadata[], instanceId: string, to: SharedThing, now: Date): InviteMetadata[] =>
  invites.filter((invite) => {
    const shared = sharedInviteOf(invite);
    return shared?.instanceId === instanceId && shared.to.kind === to.kind && shared.to.id === to.id && invitationState(invite, now) === 'open';
  });

const inviteView = (invite: InviteMetadata): ProjectPeopleView['invites'][number] =>
  ({ id: invite.id, email: invite.email ?? '', createdAt: invite.createdAt, expiresAt: invite.expiresAt ?? '' });

export const memberView = (member: Share): ProjectPeopleView['members'][number] =>
  ({ personId: member.personId, email: member.email, joinedAt: member.joinedAt, ...shareKept(member) });

export interface AppRoleChoice {
  normal: string;
  admin: string;
  choices: readonly string[];
}

const appRoleRank = (choice: AppRoleChoice, role: string): number =>
  role === choice.admin ? 2 : role === choice.normal ? 1 : 0;

export const appRoleLowered = (choice: AppRoleChoice, from: string, to: string): boolean =>
  from !== to && appRoleRank(choice, to) <= appRoleRank(choice, from);

export interface AppOnKoala extends AppRoleChoice {
  app: string;
  name: string;
  projectId?: string | undefined;
  address?: string | undefined;
}

export type AppOfPerson = { app: string; name: string; as: string } & ({ projectId: string } | { joinedAt: string });

export type KoalaInviteView = ProjectPeopleView['invites'][number] & ({ projectId: string; projectName: string } | { app: string; appName: string; as: string });

export interface KoalaPeopleView {
  people: {
    personId: string;
    email: string;
    projects: ({ projectId: string; name: string; joinedAt: string } & ProjectShare)[];
    apps: AppOfPerson[];
  }[];
  invites: KoalaInviteView[];
  apps: ({ app: string; name: string; projectId?: string | undefined } & AppRoleChoice)[];
}

const projectAppsOf = (projectShares: readonly Share[], apps: readonly AppOnKoala[], directly: ReadonlySet<string>): AppOnKoala[] =>
  apps.filter((app) => app.projectId !== undefined && !directly.has(app.app) && projectShares.some((share) => share.to.id === app.projectId));

export function koalaPeopleView(shares: readonly Share[], apps: readonly AppOnKoala[], invites: readonly InviteMetadata[], instanceId: string, now: Date): KoalaPeopleView {
  const people = new Map<string, { person: KoalaPeopleView['people'][number]; projects: Share[]; directly: Set<string> }>();
  for (const share of shares.filter((held) => held.instanceId === instanceId)) {
    const held = people.get(share.personId) ?? { person: { personId: share.personId, email: share.email, projects: [], apps: [] }, projects: [], directly: new Set<string>() };
    if (share.to.kind === 'project') {
      held.person.projects.push({ projectId: share.to.id, name: share.to.name, joinedAt: share.joinedAt, ...shareKept(share) });
      held.projects.push(share);
    } else {
      held.person.apps.push({ app: share.to.id, name: share.to.name, as: appRoleOf(share), joinedAt: share.joinedAt });
      held.directly.add(share.to.id);
    }
    people.set(share.personId, held);
  }
  for (const { person, projects, directly } of people.values()) {
    for (const project of projects) {
      person.apps.push(...projectAppsOf([project], apps, directly).map(({ app, name, admin }) => ({ app, name, projectId: project.to.id, as: admin })));
    }
  }
  return {
    people: [...people.values()].map(({ person }) => person),
    invites: [
      ...openInvitesOn(invites, instanceId, now).map(({ invite, project }): KoalaInviteView => ({ ...inviteView(invite), projectId: project.projectId, projectName: project.name })),
      ...openAppInvitesOn(invites, instanceId, now).map(({ invite, app }): KoalaInviteView => ({ ...inviteView(invite), app: app.app, appName: app.name, as: app.as })),
    ],
    apps: apps.map(({ app, name, projectId, normal, admin, choices }) => ({ app, name, ...(projectId ? { projectId } : {}), normal, admin, choices: [...choices] })),
  };
}

export interface SharedWithPerson {
  projects: { instanceId: string; projectId: string; name: string; ownerEmail: string }[];
  apps: { instanceId: string; app: string; name: string; address?: string | undefined; ownerEmail: string; projectId?: string | undefined }[];
}

export function sharedWithView(shares: readonly Share[], appsOn: ReadonlyMap<string, readonly AppOnKoala[]>, emailOf: ReadonlyMap<string, string>): SharedWithPerson {
  const ownerEmail = (share: Share): string => emailOf.get(share.ownerId) ?? 'someone whose account is gone';
  const projectShares = shares.filter((share) => share.to.kind === 'project');
  const appShares = shares.filter((share) => share.to.kind === 'app');
  const addressOf = (share: Share): string | undefined => appsOn.get(share.instanceId)?.find((app) => app.app === share.to.id)?.address;
  const directly = (instanceId: string): Set<string> => new Set(appShares.filter((share) => share.instanceId === instanceId).map((share) => share.to.id));
  return {
    projects: projectShares.map((share) => ({ instanceId: share.instanceId, projectId: share.to.id, name: share.to.name, ownerEmail: ownerEmail(share) })),
    apps: [
      ...appShares.map((share) => {
        const address = addressOf(share);
        return { instanceId: share.instanceId, app: share.to.id, name: share.to.name, ...(address ? { address } : {}), ownerEmail: ownerEmail(share) };
      }),
      ...projectShares.flatMap((share) => projectAppsOf([share], appsOn.get(share.instanceId) ?? [], directly(share.instanceId))
        .map(({ app, name, address }) => ({ instanceId: share.instanceId, app, name, ...(address ? { address } : {}), ownerEmail: ownerEmail(share), projectId: share.to.id }))),
    ],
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

export function appInviteMail(input: { inviterEmail: string; appName: string; link: string }): MailMessage {
  const app = oneLine(input.appName);
  return {
    subject: `${input.inviterEmail} shared ${app} with you on Koala`,
    text: [
      `${input.inviterEmail} shared the app "${app}" with you on Koala.`,
      '',
      `Open this link to take it: ${input.link}`,
      '',
      'It works only for this email address. If you were not expecting it, you can ignore this email.',
    ].join('\n'),
  };
}

export const removedMail = (thing: SharedThing & { name: string }): MailMessage => ({
  subject: `You were removed from ${oneLine(thing.name)} on Koala`,
  text: thing.kind === 'project'
    ? `You are no longer a collaborator on the project "${oneLine(thing.name)}" on Koala; it no longer opens for you.`
    : `The app "${oneLine(thing.name)}" on Koala is no longer shared with you; it no longer opens for you.`,
});

const listed = (names: readonly string[]): string => {
  const sorted = names.map(oneLine).sort((a, b) => a.localeCompare(b));
  return sorted.length > 1 ? `${sorted.slice(0, -1).join(', ')} and ${sorted.at(-1)!}` : sorted.join('');
};

export const removedEverywhereMail = (ownerEmail: string, names: readonly string[]): MailMessage => ({
  subject: `You were removed from ${oneLine(ownerEmail)}'s Koala`,
  text: `You are no longer on ${listed(names)} on ${oneLine(ownerEmail)}'s Koala; ${names.length > 1 ? 'they no longer open' : 'it no longer opens'} for you.`,
});

export const deletedMail = (thing: SharedThing & { name: string }): MailMessage => ({
  subject: `${oneLine(thing.name)} was deleted on Koala`,
  text: thing.kind === 'project'
    ? `The project "${oneLine(thing.name)}" you were a collaborator on was deleted by its owner; it no longer opens for you.`
    : `The app "${oneLine(thing.name)}" shared with you was deleted by its owner; it no longer opens for you.`,
});
