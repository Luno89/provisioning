import { asStored } from '../../platform/testing/as-stored.js';
import type { InviteMetadata, ProjectShare, Share, SharedThing, ShareKey, UserMetadata } from '../../platform/index.js';
import { sharedInviteOf } from '../../platform/lib/shared-invites.js';
import { shareFromMember, shareId, shareOf, type ProjectMemberBefore } from '../lib/shares.js';
import { SHARE_FIELDS, shareKept } from '../../platform/lib/permissions.js';
import { collectionIn, copied, keysWhere, MemoryRecords, ownedKeys, removeKeys, removeWhere, type Collections } from '../../platform/testing/memory-records.js';
import { inviteCodeHash } from '../../platform/lib/invite-codes.js';
import { ACCOUNT_DATA, type AccountIds, type AccountRelated } from '../lib/account-removal.js';
import type { InviteLimits } from '../lib/project-invite-limits.js';
import { RESET_CODES_SENT, type PasswordReset } from '../lib/password-reset.js';
import type { TwoFactorCode } from '../lib/second-factor.js';
import type { RememberedBrowser } from '../lib/remembered-browsers.js';
import { SIGN_UP_CODES_SENT, type PendingSignUp } from '../lib/sign-up.js';
import type { SecurityEvent, SecurityMail } from '../lib/security-events.js';
import type { Watching } from '../../platform/lib/change-streams.js';
import { FIRST_ADMIN_INVITE, seenBrowserId, shareMatches, type AccountsStore, type BrowserSeen, type EventsPage, type MailTried, type SharesOf } from '../store.js';

const duplicateKey = (key: string): Error => Object.assign(new Error(`E11000 duplicate key error: ${key}`), { code: 11000 });
const duplicateEmail = (): Error => duplicateKey('email');

interface SeenBrowserRow { ownerId: string; browser: string; firstAt: string; lastAt: string }

type Loose = Record<string, unknown>;

interface LegacyAdmin { isAdmin?: boolean }

export class MemoryAccountsStore implements AccountsStore {
  private readonly users: MemoryRecords<UserMetadata>;
  private readonly invites = new MemoryRecords<InviteMetadata>();
  private readonly held: MemoryRecords<Share>;
  private readonly pendingSignUps = new Map<string, Omit<PendingSignUp, 'id'>>();
  private readonly passwordResets: Map<string, Omit<PasswordReset, 'id'>>;
  private readonly twoFactorCodes: Map<string, Omit<TwoFactorCode, 'id'>>;
  private readonly rememberedBrowsers: Map<string, Omit<RememberedBrowser, 'id'>>;
  private readonly events: MemoryRecords<SecurityEvent>;
  private readonly mailsWaiting: MemoryRecords<SecurityMail>;
  private readonly seen: Map<string, SeenBrowserRow>;
  private limits: InviteLimits | undefined;

  constructor(private readonly collections: Collections = new Map()) {
    this.users = new MemoryRecords(collectionIn<UserMetadata>(collections, 'users'));
    this.held = new MemoryRecords(collectionIn<Share>(collections, 'shares'));
    this.passwordResets = collectionIn<Omit<PasswordReset, 'id'>>(collections, 'passwordResets');
    this.twoFactorCodes = collectionIn<Omit<TwoFactorCode, 'id'>>(collections, 'twoFactorCodes');
    this.rememberedBrowsers = collectionIn<Omit<RememberedBrowser, 'id'>>(collections, 'rememberedBrowsers');
    this.events = new MemoryRecords(collectionIn<SecurityEvent>(collections, 'securityEvents'));
    this.mailsWaiting = new MemoryRecords(collectionIn<SecurityMail>(collections, 'securityMails'));
    this.seen = collectionIn<SeenBrowserRow>(collections, 'seenBrowsers');
  }

  async ensureIndexes(): Promise<void> {}

  private putUser(user: UserMetadata): void {
    if (user.email !== '' && this.users.all().some((other) => other.id !== user.id && other.email === user.email)) throw duplicateEmail();
    this.users.put(asStored(user));
  }

  private userWhere(match: (user: UserMetadata) => boolean): UserMetadata | undefined {
    return this.users.all().find(match);
  }

  async getUsers(): Promise<UserMetadata[]> {
    return this.users.all();
  }

  async saveUser(user: UserMetadata): Promise<void> {
    this.putUser(user);
  }

  async savePersonFromRoot(person: Pick<UserMetadata, 'id' | 'email'>, at: string): Promise<void> {
    for (const other of this.users.all()) {
      if (other.id !== person.id && other.email === person.email) this.users.put({ ...other, formerEmails: [other.email, ...(other.formerEmails ?? [])], email: '' });
    }
    const held = this.users.get(person.id);
    this.putUser({
      ...(held ?? { twoFactorEnabled: false, everyEmailKept: true, createdAt: at }),
      ...(held && held.email !== person.email ? { formerEmails: [held.email, ...(held.formerEmails ?? [])].filter((email) => email !== '' && email !== person.email) } : {}),
      id: person.id, email: person.email, emailVerified: true,
    });
  }

  async saveUserList(users: UserMetadata[]): Promise<void> {
    this.users.clear();
    for (const user of users) this.putUser(user);
  }

  async getUserByEmail(email: string): Promise<UserMetadata | undefined> {
    const wanted = email.trim().toLowerCase();
    return wanted ? this.userWhere((user) => user.email === wanted) : undefined;
  }

  async getUserBySignInLink(issuer: string, subject: string): Promise<UserMetadata | undefined> {
    return this.userWhere((user) => Array.isArray(user.signInLinks) && user.signInLinks.some((link) => link.issuer === issuer && link.subject === subject));
  }

  async getUserById(id: string): Promise<UserMetadata | undefined> {
    return this.users.get(id);
  }

  async deleteUser(id: string): Promise<void> {
    this.users.delete(id);
  }

  async grantOperatorToAdmins(): Promise<number> {
    let moved = 0;
    for (const user of this.users.all() as (UserMetadata & LegacyAdmin)[]) {
      if (!('isAdmin' in user)) continue;
      const admin = user.isAdmin === true;
      this.users.change(user.id, (stored) => {
        const { isAdmin: _admin, ...held } = stored as UserMetadata & LegacyAdmin;
        const roles = held.roles ?? [];
        return admin && !roles.includes('operator') ? { ...held, roles: [...roles, 'operator'] } : held;
      });
      if (admin) moved += 1;
    }
    return moved;
  }

  async forgetDefaultModels(modelIds: readonly string[]): Promise<void> {
    for (const user of this.users.all()) {
      if (!user.defaultModelId || !modelIds.includes(user.defaultModelId)) continue;
      this.users.change(user.id, ({ defaultModelId: _gone, ...kept }) => kept);
    }
  }

  async dropGitHubCredentials(): Promise<number> {
    let dropped = 0;
    for (const user of this.users.all()) {
      if (!user.credentials || !('github' in user.credentials)) continue;
      this.users.change(user.id, (held) => {
        const credentials = { ...held.credentials } as Loose;
        delete credentials.github;
        return { ...held, credentials } as unknown as UserMetadata;
      });
      dropped += 1;
    }
    return dropped;
  }

  private ids(name: string, ownerId: string): string[] {
    return ownedKeys(this.collections, name, ownerId);
  }

  private distinct(name: string, ownerId: string, field: string): string[] {
    const values = keysWhere(this.collections, name, (row) => row.ownerId === ownerId).map((key) => (this.collections.get(name)?.get(key) as Record<string, unknown>)[field]);
    return [...new Set(values.filter((value): value is string => typeof value === 'string'))];
  }

  async accountIds(ownerId: string): Promise<AccountIds> {
    const conversations = this.ids('conversations', ownerId);
    const live = conversations
      .map((id) => ((this.collections.get('conversations')?.get(id) as { liveTurn?: { runId?: unknown } }).liveTurn?.runId))
      .filter((id): id is string => typeof id === 'string');
    const projectIds = this.ids('projects', ownerId);
    return {
      runIds: [...new Set([...this.distinct('turnLogs', ownerId, 'turnId'), ...live])],
      treeIds: this.ids('trees', ownerId),
      conversationIds: conversations,
      proposalIds: this.ids('planProposals', ownerId),
      projectIds,
      buildWorkflowIds: keysWhere(this.collections, 'pipelineRuns', (row) => typeof row.projectId === 'string' && projectIds.includes(row.projectId) && (row.status === 'queued' || row.status === 'running'))
        .map((key) => (this.collections.get('pipelineRuns')?.get(key) as Record<string, unknown>).temporalWorkflowId)
        .filter((id): id is string => typeof id === 'string'),
    };
  }

  async accountLeftovers(ownerId: string): Promise<Record<string, number>> {
    const left: Record<string, number> = {};
    const count = (name: string, found: number) => {
      if (found) left[name] = (left[name] ?? 0) + found;
    };
    for (const name of ACCOUNT_DATA.byOwner) count(name, this.ids(name, ownerId).length);
    for (const name of [...ACCOUNT_DATA.byId, ACCOUNT_DATA.last]) count(name, this.collections.get(name)?.has(ownerId) ? 1 : 0);
    count('shares', keysWhere(this.collections, 'shares', (row) => row.personId === ownerId || row.ownerId === ownerId).length);
    return left;
  }

  async removeAccountRecords(ownerId: string, related: AccountRelated): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    const count = (name: string, deleted: number) => {
      if (deleted) removed[name] = (removed[name] ?? 0) + deleted;
    };
    const inList = (list: readonly string[], value: unknown): boolean => typeof value === 'string' && list.includes(value);
    if (related.watermarkKeys.length) count('memoryWatermarks', removeKeys(this.collections, 'memoryWatermarks', related.watermarkKeys));
    if (related.projectIds.length) count('pipelineRuns', removeWhere(this.collections, 'pipelineRuns', (row) => inList(related.projectIds, row.projectId)));
    count('oidcArtifacts', removeWhere(this.collections, 'oidcArtifacts', (row) => row.accountId === ownerId));
    count('shares', removeWhere(this.collections, 'shares', (row) => row.personId === ownerId || row.ownerId === ownerId));
    for (const name of ACCOUNT_DATA.byOwner) count(name, removeKeys(this.collections, name, this.ids(name, ownerId)));
    for (const name of ACCOUNT_DATA.byId) count(name, removeKeys(this.collections, name, [ownerId]));
    count(ACCOUNT_DATA.last, removeKeys(this.collections, ACCOUNT_DATA.last, [ownerId]));
    return removed;
  }

  async addSecurityEvent(event: SecurityEvent): Promise<void> {
    if (this.events.get(event.id)) throw duplicateKey('_id');
    this.events.put(event);
  }

  async hasSecurityEvent(id: string): Promise<boolean> {
    return this.events.get(id) !== undefined;
  }

  async securityEventOf(ownerId: string, id: string): Promise<SecurityEvent | undefined> {
    const event = this.events.get(id);
    return event?.ownerId === ownerId ? event : undefined;
  }

  private eventsWhere(matches: (event: SecurityEvent) => boolean, page: EventsPage): SecurityEvent[] {
    const older = ({ at, id }: SecurityEvent): boolean => !page.before || at < page.before.at || (at === page.before.at && id < page.before.id);
    const newestFirst = (a: SecurityEvent, b: SecurityEvent): number => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1);
    return this.events.all().filter((event) => matches(event) && older(event)).sort(newestFirst).slice(0, page.limit);
  }

  async securityEventsOf(ownerId: string, page: EventsPage): Promise<SecurityEvent[]> {
    return this.eventsWhere((event) => event.ownerId === ownerId, page);
  }

  async signInsTo(instanceId: string, page: EventsPage): Promise<SecurityEvent[]> {
    return this.eventsWhere((event) => event.kind === 'signed-in' && event.koala?.instanceId === instanceId && event.ownerId !== event.koala.ownerId, page);
  }

  async queueSecurityMail(mail: SecurityMail): Promise<void> {
    if (this.mailsWaiting.get(mail.id)) throw duplicateKey('_id');
    this.mailsWaiting.put(mail);
  }

  async securityMails(): Promise<SecurityMail[]> {
    return this.mailsWaiting.all().sort((a, b) => a.event.at.localeCompare(b.event.at) || a.id.localeCompare(b.id));
  }

  async securityMailTried(id: string, tried: MailTried): Promise<void> {
    this.mailsWaiting.change(id, (mail) => ({
      ...mail, attempts: mail.attempts + 1, lastTriedAt: tried.at, lastError: tried.error,
      ...(tried.refusedUntil ? { refused: true, expiresAt: tried.refusedUntil } : {}),
    }));
  }

  async securityMailSent(id: string): Promise<void> {
    this.mailsWaiting.delete(id);
  }

  watchNewSecurityMails(on: () => void): Watching {
    const stop = this.mailsWaiting.watch((mail) => { if (mail.attempts === 0) on(); });
    return { ready: Promise.resolve(), close: async () => { stop(); } };
  }

  async browserSeen(ownerId: string, browser: string): Promise<BrowserSeen> {
    if (this.seen.has(seenBrowserId(ownerId, browser))) return 'known';
    return this.ids('seenBrowsers', ownerId).length ? 'new' : 'first';
  }

  async rememberSeenBrowser(ownerId: string, browser: string, at: string): Promise<void> {
    const id = seenBrowserId(ownerId, browser);
    this.seen.set(id, { ownerId, browser, firstAt: this.seen.get(id)?.firstAt ?? at, lastAt: at });
  }

  private ownedBy(name: string, ownerId: string): string[] {
    return this.ids(name, ownerId);
  }

  async getInvites(): Promise<InviteMetadata[]> {
    return this.invites.all();
  }

  async getInviteByCode(code: string): Promise<InviteMetadata | undefined> {
    return this.getInviteByHash(inviteCodeHash(code));
  }

  async getInviteByHash(codeHash: string): Promise<InviteMetadata | undefined> {
    return this.invites.all().find((invite) => invite.codeHash === codeHash);
  }

  async claimInvite(code: string, usedBy: string, usedAt: string): Promise<boolean> {
    return this.claimInviteByHash(inviteCodeHash(code), usedBy, usedAt);
  }

  claimInviteByHash(codeHash: string, usedBy: string, usedAt: string): Promise<boolean> {
    return Promise.resolve(this.spendInvite(codeHash, usedBy, usedAt, true));
  }

  async joinByInvite(codeHash: string, personId: string, at: string): Promise<boolean> {
    return this.spendInvite(codeHash, personId, at, false);
  }

  private spendInvite(codeHash: string, usedBy: string, usedAt: string, madeAccount: boolean): boolean {
    const open = this.invites.all().find((invite) => invite.codeHash === codeHash && !('usedBy' in invite) && !('withdrawnAt' in invite));
    const member = open ? shareOf(open, usedBy, usedAt) : undefined;
    if (!open || (!member && !madeAccount)) return false;
    this.invites.change(open.id, (invite) => ({ ...invite, usedBy, usedAt, ...(member ? { makesAccount: madeAccount } : {}) }));
    if (member) this.held.put(member);
    return true;
  }

  async withdrawInvite(inviteId: string, instanceId: string, to: SharedThing, at: string): Promise<boolean> {
    const held = this.invites.get(inviteId);
    const shared = held ? sharedInviteOf(held) : undefined;
    if (!held || shared?.instanceId !== instanceId || shared.to.kind !== to.kind || shared.to.id !== to.id || 'usedBy' in held || 'withdrawnAt' in held) return false;
    return this.invites.change(inviteId, (invite) => ({ ...invite, withdrawnAt: at }));
  }

  async shares(of: SharesOf): Promise<Share[]> {
    return this.held.all().filter(shareMatches(of)).sort((a, b) => a.id.localeCompare(b.id));
  }

  async setShareRole(key: ShareKey, share: ProjectShare): Promise<Share | undefined> {
    const held = this.held.get(shareId(key));
    if (!held) return undefined;
    const rest: Share = { ...held };
    for (const field of SHARE_FIELDS) delete rest[field];
    const next = { ...rest, ...shareKept(share) };
    this.held.put(next);
    return copied(next);
  }

  async removeShare(key: ShareKey): Promise<Share | undefined> {
    const held = this.held.get(shareId(key));
    if (held) this.held.delete(held.id);
    return held;
  }

  private async removeSharesWhere(of: SharesOf, also: (share: Share) => boolean = () => true): Promise<Share[]> {
    const shares = (await this.shares(of)).filter(also);
    for (const share of shares) this.held.delete(share.id);
    return shares;
  }

  removeSharesTo(instanceId: string, to: SharedThing): Promise<Share[]> {
    return this.removeSharesWhere({ instanceId, to });
  }

  async removeSharesToKoala(instanceId: string): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    const shares = (await this.removeSharesWhere({ instanceId })).length;
    if (shares) removed.shares = shares;
    const to = (invite: InviteMetadata) => (invite.project && 'instanceId' in invite.project ? invite.project.instanceId : invite.app?.instanceId);
    const invites = this.invites.all().filter((invite) => to(invite) === instanceId).filter((invite) => this.invites.delete(invite.id)).length;
    if (invites) removed.invites = invites;
    return removed;
  }

  removeSharesOf(instanceId: string, personId: string): Promise<Share[]> {
    return this.removeSharesWhere({ instanceId }, (share) => share.personId === personId);
  }

  async moveProjectMembersToShares(): Promise<{ moved: number }> {
    const before = collectionIn<ProjectMemberBefore>(this.collections, 'projectMembers');
    const moved = [...before.values()];
    for (const member of moved) this.held.put(shareFromMember(member));
    before.clear();
    return { moved: moved.length };
  }

  async claimFirstAdmin(userId: string, at: string): Promise<boolean> {
    if (this.invites.get(FIRST_ADMIN_INVITE)) return false;
    this.invites.put({ id: FIRST_ADMIN_INVITE, createdBy: 'setup', createdAt: at, usedBy: userId, usedAt: at });
    return true;
  }

  async saveInvite(invite: InviteMetadata): Promise<void> {
    this.invites.put(asStored(invite));
  }

  async hashInviteCodes(expiresAt: string): Promise<number> {
    let hashed = 0;
    for (const invite of this.invites.all()) {
      if (typeof invite.code !== 'string') continue;
      const used = Boolean(invite.usedBy);
      this.invites.change(invite.id, (held) => {
        const { code, ...rest } = held;
        return { ...rest, codeHash: inviteCodeHash(String(code)), ...(used || held.expiresAt ? {} : { expiresAt }) };
      });
      hashed += 1;
    }
    return hashed;
  }

  async getInviteLimits(): Promise<Partial<InviteLimits> | undefined> {
    return this.limits ? copied(this.limits) : undefined;
  }

  async saveInviteLimits(limits: InviteLimits): Promise<void> {
    this.limits = { accounts: limits.accounts, perHour: limits.perHour };
  }

  async savePendingSignUp(pending: PendingSignUp): Promise<void> {
    const { id, ...rest } = pending;
    this.pendingSignUps.set(id, asStored(copied(rest)));
  }

  async getPendingSignUp(id: string): Promise<PendingSignUp | undefined> {
    const held = this.pendingSignUps.get(id);
    return held ? { id, ...copied(held) } : undefined;
  }

  async wrongSignUpCode(id: string): Promise<number> {
    return this.bump(this.pendingSignUps.get(id));
  }

  async newSignUpCode(id: string, codeHash: string, expiresAt: Date): Promise<boolean> {
    return this.resend(this.pendingSignUps.get(id), SIGN_UP_CODES_SENT, codeHash, expiresAt);
  }

  async deletePendingSignUp(id: string): Promise<boolean> {
    return this.pendingSignUps.delete(id);
  }

  async savePasswordReset(reset: PasswordReset): Promise<void> {
    const { id, ...rest } = reset;
    this.passwordResets.set(id, asStored(copied(rest)));
  }

  async getPasswordReset(id: string): Promise<PasswordReset | undefined> {
    const held = this.passwordResets.get(id);
    return held ? { id, ...copied(held) } : undefined;
  }

  async wrongResetCode(id: string): Promise<number> {
    return this.bump(this.passwordResets.get(id));
  }

  async newResetCode(id: string, codeHash: string, expiresAt: Date): Promise<boolean> {
    return this.resend(this.passwordResets.get(id), RESET_CODES_SENT, codeHash, expiresAt);
  }

  async deletePasswordReset(id: string): Promise<boolean> {
    return this.passwordResets.delete(id);
  }

  async saveTwoFactorCode(code: TwoFactorCode): Promise<void> {
    const { id, ...rest } = code;
    this.twoFactorCodes.set(id, copied(rest));
  }

  async getTwoFactorCode(id: string): Promise<TwoFactorCode | undefined> {
    const held = this.twoFactorCodes.get(id);
    return held ? { id, ownerId: String(held.ownerId), codeHash: String(held.codeHash), expiresAt: copied(held.expiresAt) } : undefined;
  }

  async takeTwoFactorCode(id: string): Promise<boolean> {
    return this.twoFactorCodes.delete(id);
  }

  async dropTwoFactorCodesOf(ownerId: string): Promise<void> {
    for (const id of this.ownedBy('twoFactorCodes', ownerId)) this.twoFactorCodes.delete(id);
  }

  async saveRememberedBrowser(browser: RememberedBrowser): Promise<void> {
    const { id, ...rest } = browser;
    this.rememberedBrowsers.set(id, copied(rest));
  }

  async getRememberedBrowser(id: string): Promise<RememberedBrowser | undefined> {
    const held = this.rememberedBrowsers.get(id);
    return held ? { id, ownerId: String(held.ownerId), account: String(held.account), expiresAt: copied(held.expiresAt) } : undefined;
  }

  async forgetBrowsersOf(ownerId: string, except?: string | undefined): Promise<void> {
    for (const id of this.ownedBy('rememberedBrowsers', ownerId)) if (id !== except) this.rememberedBrowsers.delete(id);
  }

  private bump(held: { wrong: number } | undefined): number {
    if (!held) return Number.POSITIVE_INFINITY;
    held.wrong += 1;
    return held.wrong;
  }

  private resend(held: { sent: number; codeHash: string; expiresAt: Date } | undefined, most: number, codeHash: string, expiresAt: Date): boolean {
    if (!held || !(held.sent < most)) return false;
    held.codeHash = codeHash;
    held.expiresAt = copied(expiresAt);
    held.sent += 1;
    return true;
  }
}
