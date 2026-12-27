import { randomUUID } from 'node:crypto';
import { appRoleOf, holds, inviteCodeHash, inviteExpiry, newInviteCode, type InviteMetadata, type MailMessage, type Principal, type ProjectShare, type Share, type SharedThing, type UserMetadata } from '../../platform/index.js';
import { DEFAULT_INVITE_LIMITS, projectInviteRefusal, type InviteLimits } from '../lib/project-invite-limits.js';
import { appInviteMail, appRoleLowered, deletedMail, invitationState, joinLink, joinRefusal, koalaPeopleView, memberView, peopleView, projectInviteMail, removedEverywhereMail, removedMail, sharedInviteOf, sharedWithView, waitingOn, type AppOnKoala, type InvitationState, type KoalaPeopleView, type ProjectPeopleView, type SharedWithPerson } from '../lib/project-people.js';
import { appThing, projectThing } from '../lib/shares.js';
import { emailProblem, normalEmail } from '../lib/sign-up.js';
import type { AccountsStore } from '../store.js';

export type { AppOnKoala, AppRoleChoice, KoalaPeopleView, SharedWithPerson } from '../lib/project-people.js';

export type PeopleOutcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409 | 410 | 429; error: string };

export interface PeopleChange {
  instanceId: string;
  projectId?: string | undefined;
  app?: string | undefined;
  people: readonly string[];
}

const changeOn = (instanceId: string, to: SharedThing, people: readonly string[]): PeopleChange =>
  (to.kind === 'project' ? { instanceId, projectId: to.id, people } : { instanceId, app: to.id, people });

const NOT_HELD: Readonly<Record<SharedThing['kind'], { owner: string; person: string; invite: string }>> = {
  project: { owner: 'That person is not on this project', person: 'You are not on that project', invite: 'There is no invite waiting with that id on this project' },
  app: { owner: 'That app is not shared with that person', person: 'That app is not shared with you', invite: 'There is no invite waiting with that id for this app' },
};

const APP_NOT_SIGNING_IN = 'Root signs no one in to that app yet, so it cannot be shared: it is shared once its sign-in through root is set up';

const inOrder = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : names.join(''));

const roleRefusal = (app: AppOnKoala, as: unknown): string | undefined =>
  (typeof as === 'string' && app.choices.includes(as) ? undefined : `${app.name} has no role "${String(as)}"; its roles are ${inOrder(app.choices)}`);

export interface AppOfKoala {
  instanceId: string;
  ownerId: string;
  app: string;
}

export interface AppRoleHeld {
  app: string;
  name: string;
  as: string;
  joinedAt: string;
}

export interface PeopleDeps {
  store: Pick<AccountsStore, 'getUserById' | 'getInvites' | 'getInviteByCode' | 'saveInvite' | 'getInviteLimits' | 'joinByInvite' | 'withdrawInvite' | 'shares' | 'removeShare' | 'removeSharesTo' | 'removeSharesOf' | 'setShareRole'>;
  principalFor(user: Pick<UserMetadata, 'id' | 'roles'>): Principal;
  mail?: { available(): { ok: true } | { ok: false; why: string }; toAddress(to: string, message: MailMessage): Promise<void> } | undefined;
  provider: {
    removedFrom(share: Share, at: string): Promise<void>;
    narrowed(share: Share, at: string): Promise<void>;
    appsOn(instanceId: string): Promise<AppOnKoala[]>;
  };
  changed(change: PeopleChange): void;
  rootUrl: string;
  now?: (() => Date) | undefined;
}

export interface ProjectOfKoala {
  instanceId: string;
  ownerId: string;
  projectId: string;
  projectName: string;
}

export interface InviteSent {
  invite: ProjectPeopleView['invites'][number];
  link: string;
  emailed: boolean;
  why?: string | undefined;
}

export type Invitation = ({ projectName: string } | { appName: string }) & {
  inviterEmail: string;
  email: string;
  state: InvitationState;
};

export type Joined =
  | { instanceId: string; projectId: string; projectName: string }
  | { instanceId: string; app: string; appName: string; address?: string | undefined };

const STATE_STATUS: Readonly<Record<InvitationState, 403 | 404 | 410>> = { open: 403, used: 410, expired: 410, withdrawn: 410, hub: 410 };

export class People {
  constructor(private readonly deps: PeopleDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async send(to: string, message: MailMessage): Promise<{ emailed: boolean; why?: string | undefined }> {
    const available = this.deps.mail?.available() ?? { ok: false as const, why: 'this root sends no email' };
    if (!available.ok) return { emailed: false, why: available.why };
    try {
      await this.deps.mail!.toAddress(to, message);
      return { emailed: true };
    } catch (err) {
      return { emailed: false, why: (err as Error).message };
    }
  }

  async peopleOf(instanceId: string, projectId: string): Promise<ProjectPeopleView> {
    const [shares, invites] = await Promise.all([this.deps.store.shares({ instanceId, to: projectThing(projectId) }), this.deps.store.getInvites()]);
    return peopleView(shares, invites, instanceId, projectId, this.now());
  }

  async everyoneOn(instanceId: string): Promise<KoalaPeopleView> {
    const [shares, apps, invites] = await Promise.all([this.deps.store.shares({ instanceId }), this.deps.provider.appsOn(instanceId), this.deps.store.getInvites()]);
    return koalaPeopleView(shares, apps, invites, instanceId, this.now());
  }

  sharesOf(personId: string): Promise<Share[]> {
    return this.deps.store.shares({ personId });
  }

  async sharedWith(personId: string): Promise<SharedWithPerson> {
    const shares = await this.sharesOf(personId);
    const instances = [...new Set(shares.map((share) => share.instanceId))];
    const owners = [...new Set(shares.map((share) => share.ownerId))];
    const appsOn = new Map(await Promise.all(instances.map(async (instanceId) => [instanceId, await this.deps.provider.appsOn(instanceId)] as const)));
    const emails = new Map((await Promise.all(owners.map(async (ownerId) => [ownerId, (await this.deps.store.getUserById(ownerId))?.email] as const)))
      .flatMap(([ownerId, email]) => (email ? [[ownerId, email] as const] : [])));
    return sharedWithView(shares, appsOn, emails);
  }

  private async emailOf(personId: string): Promise<string> {
    return (await this.deps.store.getUserById(personId))?.email ?? 'someone whose account is gone';
  }

  private async inviting(
    request: { instanceId: string; ownerId: string; email: unknown },
    to: SharedThing & { name: string },
    invited: Pick<InviteMetadata, 'project' | 'app'>,
    mail: (inviterEmail: string, link: string) => MailMessage,
  ): Promise<PeopleOutcome<InviteSent>> {
    const email = normalEmail(request.email);
    const problem = emailProblem(email);
    if (problem) return { ok: false, status: 400, error: problem };
    const inviter = await this.deps.store.getUserById(request.ownerId);
    if (!inviter || inviter.removal) return { ok: false, status: 404, error: 'Root does not know who is inviting' };
    if (inviter.email.toLowerCase() === email) return { ok: false, status: 400, error: `You own this ${to.kind} already` };
    const holding = await this.deps.store.shares({ instanceId: request.instanceId, to: { kind: to.kind, id: to.id } });
    if (holding.some((held) => held.email === email)) {
      return { ok: false, status: 409, error: to.kind === 'project' ? `${email} is on this project already` : `${email} has ${to.name} already` };
    }
    const at = this.now();
    const limits: InviteLimits = { ...DEFAULT_INVITE_LIMITS, ...(await this.deps.store.getInviteLimits()) };
    const refused = projectInviteRefusal(await this.deps.store.getInvites(), { ...inviter, operator: holds(this.deps.principalFor(inviter), 'operator') }, limits, at);
    if (refused) return { ok: false, status: 429, error: refused };
    const code = newInviteCode();
    const invite: InviteMetadata = {
      id: randomUUID(),
      codeHash: inviteCodeHash(code),
      createdBy: request.ownerId,
      createdAt: at.toISOString(),
      expiresAt: inviteExpiry(at),
      email,
      ...invited,
    };
    await this.deps.store.saveInvite(invite);
    this.deps.changed(changeOn(request.instanceId, to, []));
    const link = joinLink(this.deps.rootUrl, code);
    const sent = await this.send(email, mail(inviter.email, link));
    return { ok: true, value: { invite: { id: invite.id, email, createdAt: invite.createdAt, expiresAt: invite.expiresAt! }, link, ...sent } };
  }

  invite(request: ProjectOfKoala & { email: unknown }): Promise<PeopleOutcome<InviteSent>> {
    return this.inviting(
      request,
      { ...projectThing(request.projectId), name: request.projectName },
      { project: { instanceId: request.instanceId, projectId: request.projectId, name: request.projectName, role: 'collaborator' } },
      (inviterEmail, link) => projectInviteMail({ inviterEmail, projectName: request.projectName, link }),
    );
  }

  private async appOn(instanceId: string, app: string): Promise<AppOnKoala | undefined> {
    return (await this.deps.provider.appsOn(instanceId)).find((held) => held.app === app);
  }

  async shareApp(request: AppOfKoala & { email: unknown; as?: unknown }): Promise<PeopleOutcome<InviteSent>> {
    const app = await this.appOn(request.instanceId, request.app);
    if (!app) return { ok: false, status: 404, error: APP_NOT_SIGNING_IN };
    const as = request.as === undefined ? app.normal : request.as;
    const wrongRole = roleRefusal(app, as);
    if (wrongRole) return { ok: false, status: 400, error: wrongRole };
    return this.inviting(
      request,
      { ...appThing(app.app), name: app.name },
      { app: { instanceId: request.instanceId, app: app.app, name: app.name, as: as as string } },
      (inviterEmail, link) => appInviteMail({ inviterEmail, appName: app.name, link }),
    );
  }

  async setAppRole(instanceId: string, appId: string, personId: string, as: unknown): Promise<PeopleOutcome<AppRoleHeld>> {
    const app = await this.appOn(instanceId, appId);
    if (!app) return { ok: false, status: 404, error: APP_NOT_SIGNING_IN };
    const wrongRole = roleRefusal(app, as);
    if (wrongRole) return { ok: false, status: 400, error: wrongRole };
    const held = (await this.deps.store.shares({ instanceId, to: appThing(appId) })).find((share) => share.personId === personId);
    const share = held && await this.deps.store.setShareRole({ instanceId, to: appThing(appId), personId }, { as: as as string });
    if (!held || !share) return { ok: false, status: 404, error: NOT_HELD.app.owner };
    if (appRoleLowered(app, appRoleOf(held), appRoleOf(share))) await this.deps.provider.narrowed(share, this.now().toISOString());
    this.deps.changed(changeOn(instanceId, share.to, [personId]));
    return { ok: true, value: { app: share.to.id, name: share.to.name, as: appRoleOf(share), joinedAt: share.joinedAt } };
  }

  async invitation(code: string): Promise<Invitation | undefined> {
    const invite = await this.deps.store.getInviteByCode(code);
    const shared = invite ? sharedInviteOf(invite) : undefined;
    if (!invite || (!shared && !invite.project)) return undefined;
    const named = shared?.to.kind === 'app' ? { appName: shared.to.name } : { projectName: invite.project!.name };
    return { ...named, inviterEmail: await this.emailOf(invite.createdBy), email: invite.email ?? '', state: invitationState(invite, this.now()) };
  }

  private async joinedOn(instanceId: string, to: SharedThing & { name: string }): Promise<Joined> {
    if (to.kind === 'project') return { instanceId, projectId: to.id, projectName: to.name };
    const address = (await this.appOn(instanceId, to.id))?.address;
    return { instanceId, app: to.id, appName: to.name, ...(address ? { address } : {}) };
  }

  async join(code: string, person: { id: string; email: string }): Promise<PeopleOutcome<Joined>> {
    const invite = await this.deps.store.getInviteByCode(code);
    const madeTheirAccount = invite?.usedBy === person.id && invite.makesAccount === true ? sharedInviteOf(invite) : undefined;
    if (madeTheirAccount && (await this.deps.store.shares({ instanceId: madeTheirAccount.instanceId, to: { kind: madeTheirAccount.to.kind, id: madeTheirAccount.to.id } })).some((share) => share.personId === person.id)) {
      return { ok: true, value: await this.joinedOn(madeTheirAccount.instanceId, madeTheirAccount.to) };
    }
    const at = this.now();
    const refused = joinRefusal(invite, person.email, at);
    if (refused) return { ok: false, status: invite ? STATE_STATUS[invitationState(invite, at)] : 404, error: refused };
    const shared = sharedInviteOf(invite!)!;
    if (!(await this.deps.store.joinByInvite(inviteCodeHash(code), person.id, at.toISOString()))) {
      return { ok: false, status: 410, error: 'This invite has already been used; ask whoever sent it for a new one' };
    }
    this.deps.changed(changeOn(shared.instanceId, shared.to, [person.id]));
    return { ok: true, value: await this.joinedOn(shared.instanceId, shared.to) };
  }

  async withdraw(instanceId: string, to: SharedThing, inviteId: string): Promise<PeopleOutcome<Record<string, never>>> {
    if (!(await this.deps.store.withdrawInvite(inviteId, instanceId, to, this.now().toISOString()))) {
      return { ok: false, status: 404, error: NOT_HELD[to.kind].invite };
    }
    this.deps.changed(changeOn(instanceId, to, []));
    return { ok: true, value: {} };
  }

  private async ended(share: Share): Promise<void> {
    await this.deps.provider.removedFrom(share, this.now().toISOString());
    this.deps.changed(changeOn(share.instanceId, share.to, [share.personId]));
  }

  async setShare(instanceId: string, projectId: string, personId: string, change: { share: ProjectShare; narrowed: boolean }): Promise<PeopleOutcome<ProjectPeopleView['members'][number]>> {
    const share = await this.deps.store.setShareRole({ instanceId, to: projectThing(projectId), personId }, change.share);
    if (!share) return { ok: false, status: 404, error: 'That person is not on this project' };
    if (change.narrowed) await this.deps.provider.narrowed(share, this.now().toISOString());
    this.deps.changed({ instanceId, projectId, people: [personId] });
    return { ok: true, value: memberView(share) };
  }

  async appShared(instanceId: string, projectId: string): Promise<void> {
    const shares = await this.deps.store.shares({ instanceId, to: projectThing(projectId) });
    this.deps.changed({ instanceId, projectId, people: shares.map((share) => share.personId) });
  }

  async remove(instanceId: string, to: SharedThing, personId: string): Promise<PeopleOutcome<Record<string, never>>> {
    const share = await this.deps.store.removeShare({ instanceId, to, personId });
    if (!share) return { ok: false, status: 404, error: NOT_HELD[to.kind].owner };
    await this.deps.provider.removedFrom(share, this.now().toISOString());
    await this.send(share.email, removedMail(share.to));
    this.deps.changed(changeOn(instanceId, to, [personId]));
    return { ok: true, value: {} };
  }

  async removeEverywhere(instanceId: string, personId: string): Promise<PeopleOutcome<{ removed: number }>> {
    const shares = await this.deps.store.removeSharesOf(instanceId, personId);
    if (!shares.length) return { ok: false, status: 404, error: 'Nothing on this Koala is shared with that person' };
    for (const share of shares) await this.ended(share);
    await this.send(shares[0]!.email, removedEverywhereMail(await this.emailOf(shares[0]!.ownerId), shares.map((share) => share.to.name)));
    return { ok: true, value: { removed: shares.length } };
  }

  async leave(personId: string, instanceId: string, to: SharedThing): Promise<PeopleOutcome<Record<string, never>>> {
    const share = await this.deps.store.removeShare({ instanceId, to, personId });
    if (!share) return { ok: false, status: 404, error: NOT_HELD[to.kind].person };
    await this.ended(share);
    return { ok: true, value: {} };
  }

  async deleted(instanceId: string, to: SharedThing): Promise<PeopleOutcome<{ removed: number }>> {
    const at = this.now();
    for (const waiting of waitingOn(await this.deps.store.getInvites(), instanceId, to, at)) await this.deps.store.withdrawInvite(waiting.id, instanceId, to, at.toISOString());
    const shares = await this.deps.store.removeSharesTo(instanceId, to);
    for (const share of shares) {
      await this.deps.provider.removedFrom(share, at.toISOString());
      await this.send(share.email, deletedMail(share.to));
    }
    this.deps.changed(changeOn(instanceId, to, shares.map((share) => share.personId)));
    return { ok: true, value: { removed: shares.length } };
  }
}
