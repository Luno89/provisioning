import { randomUUID } from 'node:crypto';
import { holds, inviteCodeHash, inviteExpiry, newInviteCode, type InviteMetadata, type MailMessage, type Principal, type ProjectMember, type ProjectShare, type UserMetadata } from '../../platform/index.js';
import { DEFAULT_INVITE_LIMITS, projectInviteRefusal, type InviteLimits } from '../lib/project-invite-limits.js';
import { collaboratorInviteOf, deletedMail, invitationState, joinLink, joinRefusal, memberView, peopleView, projectInviteMail, removedMail, type InvitationState, type ProjectPeopleView } from '../lib/project-people.js';
import { emailProblem, normalEmail } from '../lib/sign-up.js';
import type { AccountsStore } from '../store.js';

export type PeopleOutcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409 | 410 | 429; error: string };

export interface PeopleChange {
  instanceId: string;
  projectId: string;
  people: readonly string[];
}

export interface ProjectPeopleDeps {
  store: Pick<AccountsStore, 'getUserById' | 'getInvites' | 'getInviteByCode' | 'saveInvite' | 'getInviteLimits' | 'joinByInvite' | 'withdrawInvite' | 'projectMembers' | 'removeProjectMember' | 'removeProjectMembers' | 'setProjectMemberShare'>;
  principalFor(user: Pick<UserMetadata, 'id' | 'roles'>): Principal;
  mail?: { available(): { ok: true } | { ok: false; why: string }; toAddress(to: string, message: MailMessage): Promise<void> } | undefined;
  removed(member: ProjectMember, at: string): Promise<void>;
  narrowed(member: ProjectMember, at: string): Promise<void>;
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

export interface Invitation {
  projectName: string;
  inviterEmail: string;
  email: string;
  state: InvitationState;
}

export interface Joined {
  instanceId: string;
  projectId: string;
  projectName: string;
}

const STATE_STATUS: Readonly<Record<InvitationState, 403 | 404 | 410>> = { open: 403, used: 410, expired: 410, withdrawn: 410, hub: 410 };

export class ProjectPeople {
  constructor(private readonly deps: ProjectPeopleDeps) {}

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
    const [members, invites] = await Promise.all([this.deps.store.projectMembers({ instanceId, projectId }), this.deps.store.getInvites()]);
    return peopleView(members, invites, instanceId, projectId, this.now());
  }

  projectsOf(personId: string): Promise<ProjectMember[]> {
    return this.deps.store.projectMembers({ personId });
  }

  async projectsOn(personId: string): Promise<Array<ProjectMember & { ownerEmail: string }>> {
    return Promise.all((await this.projectsOf(personId)).map(async (member) => ({ ...member, ownerEmail: await this.emailOf(member.ownerId) })));
  }

  private async emailOf(personId: string): Promise<string> {
    return (await this.deps.store.getUserById(personId))?.email ?? 'someone whose account is gone';
  }

  async invite(request: ProjectOfKoala & { email: unknown }): Promise<PeopleOutcome<InviteSent>> {
    const email = normalEmail(request.email);
    const problem = emailProblem(email);
    if (problem) return { ok: false, status: 400, error: problem };
    const inviter = await this.deps.store.getUserById(request.ownerId);
    if (!inviter || inviter.removal) return { ok: false, status: 404, error: 'Root does not know who is inviting' };
    if (inviter.email.toLowerCase() === email) return { ok: false, status: 400, error: 'You own this project already' };
    const members = await this.deps.store.projectMembers({ instanceId: request.instanceId, projectId: request.projectId });
    if (members.some((member) => member.email === email)) return { ok: false, status: 409, error: `${email} is on this project already` };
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
      project: { instanceId: request.instanceId, projectId: request.projectId, name: request.projectName, role: 'collaborator' },
    };
    await this.deps.store.saveInvite(invite);
    this.deps.changed({ instanceId: request.instanceId, projectId: request.projectId, people: [] });
    const link = joinLink(this.deps.rootUrl, code);
    const sent = await this.send(email, projectInviteMail({ inviterEmail: inviter.email, projectName: request.projectName, link }));
    return { ok: true, value: { invite: { id: invite.id, email, createdAt: invite.createdAt, expiresAt: invite.expiresAt! }, link, ...sent } };
  }

  async invitation(code: string): Promise<Invitation | undefined> {
    const invite = await this.deps.store.getInviteByCode(code);
    if (!invite?.project) return undefined;
    return { projectName: invite.project.name, inviterEmail: await this.emailOf(invite.createdBy), email: invite.email ?? '', state: invitationState(invite, this.now()) };
  }

  async join(code: string, person: { id: string; email: string }): Promise<PeopleOutcome<Joined>> {
    const invite = await this.deps.store.getInviteByCode(code);
    const madeTheirAccount = invite?.usedBy === person.id && invite.makesAccount === true ? collaboratorInviteOf(invite) : undefined;
    if (madeTheirAccount && (await this.deps.store.projectMembers(madeTheirAccount)).some((member) => member.personId === person.id)) {
      return { ok: true, value: { instanceId: madeTheirAccount.instanceId, projectId: madeTheirAccount.projectId, projectName: madeTheirAccount.name } };
    }
    const at = this.now();
    const refused = joinRefusal(invite, person.email, at);
    if (refused) return { ok: false, status: invite ? STATE_STATUS[invitationState(invite, at)] : 404, error: refused };
    const project = collaboratorInviteOf(invite!)!;
    if (!(await this.deps.store.joinByInvite(inviteCodeHash(code), person.id, at.toISOString()))) {
      return { ok: false, status: 410, error: 'This invite has already been used; ask whoever sent it for a new one' };
    }
    this.deps.changed({ instanceId: project.instanceId, projectId: project.projectId, people: [person.id] });
    return { ok: true, value: { instanceId: project.instanceId, projectId: project.projectId, projectName: project.name } };
  }

  async withdraw(instanceId: string, projectId: string, inviteId: string): Promise<PeopleOutcome<Record<string, never>>> {
    if (!(await this.deps.store.withdrawInvite(inviteId, instanceId, projectId, this.now().toISOString()))) {
      return { ok: false, status: 404, error: 'There is no invite waiting with that id on this project' };
    }
    this.deps.changed({ instanceId, projectId, people: [] });
    return { ok: true, value: {} };
  }

  private async ended(member: ProjectMember, message: MailMessage): Promise<void> {
    await this.deps.removed(member, this.now().toISOString());
    await this.send(member.email, message);
  }

  async setShare(instanceId: string, projectId: string, personId: string, change: { share: ProjectShare; narrowed: boolean }): Promise<PeopleOutcome<ProjectPeopleView['members'][number]>> {
    const member = await this.deps.store.setProjectMemberShare(instanceId, projectId, personId, change.share);
    if (!member) return { ok: false, status: 404, error: 'That person is not on this project' };
    if (change.narrowed) await this.deps.narrowed(member, this.now().toISOString());
    this.deps.changed({ instanceId, projectId, people: [personId] });
    return { ok: true, value: memberView(member) };
  }

  async appShared(instanceId: string, projectId: string): Promise<void> {
    const members = await this.deps.store.projectMembers({ instanceId, projectId });
    this.deps.changed({ instanceId, projectId, people: members.map((member) => member.personId) });
  }

  async remove(instanceId: string, projectId: string, personId: string): Promise<PeopleOutcome<Record<string, never>>> {
    const member = (await this.deps.store.projectMembers({ instanceId, projectId })).find((held) => held.personId === personId);
    if (!member || !(await this.deps.store.removeProjectMember(instanceId, projectId, personId))) return { ok: false, status: 404, error: 'That person is not on this project' };
    await this.ended(member, removedMail(member.projectName));
    this.deps.changed({ instanceId, projectId, people: [personId] });
    return { ok: true, value: {} };
  }

  async projectDeleted(instanceId: string, projectId: string): Promise<PeopleOutcome<{ removed: number }>> {
    const at = this.now().toISOString();
    for (const waiting of (await this.peopleOf(instanceId, projectId)).invites) await this.deps.store.withdrawInvite(waiting.id, instanceId, projectId, at);
    const members = await this.deps.store.removeProjectMembers(instanceId, projectId);
    for (const member of members) await this.ended(member, deletedMail(member.projectName));
    this.deps.changed({ instanceId, projectId, people: members.map((member) => member.personId) });
    return { ok: true, value: { removed: members.length } };
  }
}
