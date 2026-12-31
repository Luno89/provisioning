import { ACCOUNT_DATA, type AccountIds, type AccountRelated } from './lib/account-removal.js';
import { type AreaStore, fromDoc, toDoc } from '../platform/lib/collection.js';
import { MongoServerError, type Collection, type Db, type Document } from 'mongodb';
import type { InviteMetadata, ProjectShare, Share, SharedThing, ShareKey, UserMetadata } from '../platform/index.js';
import { shareFromMember, shareId, shareOf, type ProjectMemberBefore } from './lib/shares.js';
import { SHARE_FIELDS, shareKept } from '../platform/lib/permissions.js';
import type { InviteLimits } from './lib/project-invite-limits.js';
import { SIGN_UP_CODES_SENT, type PendingSignUp } from './lib/sign-up.js';
import { inviteCodeHash } from '../platform/lib/invite-codes.js';
import type { TwoFactorCode } from './lib/second-factor.js';
import type { RememberedBrowser } from './lib/remembered-browsers.js';
import { RESET_CODES_SENT, type PasswordReset } from './lib/password-reset.js';
import { keptUntil, type SecurityEvent, type SecurityMail } from './lib/security-events.js';
import { keepWrittenDocuments, watchWrites, type Watching } from '../platform/lib/change-streams.js';
import { sessionOf, type Tx } from '../platform/lib/transaction.js';

const INDEX_MADE_OTHERWISE = [85, 86];
const INDEX_ALREADY_GONE = 27;
const EACH_KNOWN_EMAIL_ONCE = 'each_known_email_once';
const EVERY_EMAIL_ONCE = 'email_1';

export const FIRST_ADMIN_INVITE = 'first-admin';

export interface AccountsStore extends AreaStore {
  getUsers(): Promise<UserMetadata[]>;
  grantOperatorToAdmins(): Promise<number>;
  accountIds(ownerId: string): Promise<AccountIds>;
  removeAccountRecords(ownerId: string, related: AccountRelated): Promise<Record<string, number>>;
  accountLeftovers(ownerId: string): Promise<Record<string, number>>;
  saveUser(user: UserMetadata, tx?: Tx): Promise<void>;
  savePersonFromRoot(person: Pick<UserMetadata, 'id' | 'email'>, at: string): Promise<void>;
  saveUserList(users: UserMetadata[]): Promise<void>;
  getUserByEmail(email: string): Promise<UserMetadata | undefined>;
  getUserBySignInLink(issuer: string, subject: string): Promise<UserMetadata | undefined>;
  dropGitHubCredentials(): Promise<number>;
  forgetDefaultModels(modelIds: readonly string[]): Promise<void>;
  getUserById(id: string, tx?: Tx): Promise<UserMetadata | undefined>;
  deleteUser(id: string): Promise<void>;
  getInvites(): Promise<InviteMetadata[]>;
  getInviteByCode(code: string): Promise<InviteMetadata | undefined>;
  claimInvite(code: string, usedBy: string, usedAt: string): Promise<boolean>;
  getInviteByHash(codeHash: string): Promise<InviteMetadata | undefined>;
  claimInviteByHash(codeHash: string, usedBy: string, usedAt: string): Promise<boolean>;
  savePendingSignUp(pending: PendingSignUp): Promise<void>;
  getPendingSignUp(id: string): Promise<PendingSignUp | undefined>;
  wrongSignUpCode(id: string): Promise<number>;
  newSignUpCode(id: string, codeHash: string, expiresAt: Date): Promise<boolean>;
  deletePendingSignUp(id: string): Promise<boolean>;
  saveTwoFactorCode(code: TwoFactorCode): Promise<void>;
  getTwoFactorCode(id: string): Promise<TwoFactorCode | undefined>;
  takeTwoFactorCode(id: string): Promise<boolean>;
  dropTwoFactorCodesOf(ownerId: string): Promise<void>;
  saveRememberedBrowser(browser: RememberedBrowser): Promise<void>;
  getRememberedBrowser(id: string): Promise<RememberedBrowser | undefined>;
  forgetBrowsersOf(ownerId: string, except?: string | undefined): Promise<void>;
  savePasswordReset(reset: PasswordReset): Promise<void>;
  getPasswordReset(id: string): Promise<PasswordReset | undefined>;
  wrongResetCode(id: string): Promise<number>;
  newResetCode(id: string, codeHash: string, expiresAt: Date): Promise<boolean>;
  deletePasswordReset(id: string, tx?: Tx): Promise<boolean>;
  hashInviteCodes(expiresAt: string): Promise<number>;
  claimFirstAdmin(userId: string, at: string): Promise<boolean>;
  saveInvite(invite: InviteMetadata): Promise<void>;
  getInviteLimits(): Promise<Partial<InviteLimits> | undefined>;
  saveInviteLimits(limits: InviteLimits): Promise<void>;
  joinByInvite(codeHash: string, personId: string, at: string): Promise<boolean>;
  withdrawInvite(inviteId: string, instanceId: string, to: SharedThing, at: string): Promise<boolean>;
  shares(of: SharesOf): Promise<Share[]>;
  setShareRole(key: ShareKey, share: ProjectShare): Promise<Share | undefined>;
  removeShare(key: ShareKey): Promise<Share | undefined>;
  removeSharesTo(instanceId: string, to: SharedThing): Promise<Share[]>;
  removeSharesToKoala(instanceId: string): Promise<Record<string, number>>;
  removeSharesOf(instanceId: string, personId: string): Promise<Share[]>;
  moveProjectMembersToShares(): Promise<{ moved: number }>;
  addSecurityEvent(event: SecurityEvent, tx?: Tx): Promise<void>;
  hasSecurityEvent(id: string, tx?: Tx): Promise<boolean>;
  securityEventOf(ownerId: string, id: string): Promise<SecurityEvent | undefined>;
  securityEventsOf(ownerId: string, page: EventsPage): Promise<SecurityEvent[]>;
  signInsTo(instanceId: string, page: EventsPage): Promise<SecurityEvent[]>;
  queueSecurityMail(mail: SecurityMail, tx?: Tx): Promise<void>;
  securityMails(): Promise<SecurityMail[]>;
  securityMailTried(id: string, tried: MailTried): Promise<void>;
  securityMailSent(id: string): Promise<void>;
  watchNewSecurityMails(on: () => void): Watching;
  browserSeen(ownerId: string, browser: string): Promise<BrowserSeen>;
  rememberSeenBrowser(ownerId: string, browser: string, at: string): Promise<void>;
}

export interface EventsPage {
  limit: number;
  before?: { at: string; id: string } | undefined;
}

export interface MailTried {
  at: string;
  error: string;
  refusedUntil?: Date | undefined;
}

export type BrowserSeen = 'first' | 'new' | 'known';

export const seenBrowserId = (ownerId: string, browser: string): string => `${ownerId}:${browser}`;

export type SharesOf = { instanceId: string; to?: SharedThing | undefined } | { personId: string };

export const sharesFilter = (of: SharesOf): Record<string, string> =>
  'personId' in of ? { personId: of.personId } : { instanceId: of.instanceId, ...(of.to ? { 'to.kind': of.to.kind, 'to.id': of.to.id } : {}) };

export const shareMatches = (of: SharesOf) => (share: Share): boolean =>
  'personId' in of ? share.personId === of.personId : share.instanceId === of.instanceId && (!of.to || (share.to.kind === of.to.kind && share.to.id === of.to.id));

const OPEN_INVITE = { usedBy: { $exists: false }, withdrawnAt: { $exists: false } };

type KeyedDoc = Document & { _id: string };

export class MongoAccountsStore implements AccountsStore {
  constructor(private readonly db: () => Db) {}

  private get conversations(): Collection {
    return this.db().collection('conversations');
  }

  private get invites(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('invites');
  }

  private get pendingSignUps(): Collection {
    return this.db().collection('pendingSignUps');
  }

  private get passwordResets(): Collection {
    return this.db().collection('passwordResets');
  }

  private get twoFactorCodes(): Collection {
    return this.db().collection('twoFactorCodes');
  }

  private get rememberedBrowsers(): Collection {
    return this.db().collection('rememberedBrowsers');
  }

  private get pipelineRuns(): Collection {
    return this.db().collection('pipelineRuns');
  }

  private get turnLogs(): Collection {
    return this.db().collection('turnLogs');
  }

  private get users(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('users');
  }

  private get sharesHeld(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('shares');
  }

  private get securityEvents(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('securityEvents');
  }

  private get mailsWaiting(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('securityMails');
  }

  private get seenBrowsers(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('seenBrowsers');
  }

  private get projectMembersBefore(): Collection<KeyedDoc> {
    return this.db().collection<KeyedDoc>('projectMembers');
  }

  private async indexEmails(): Promise<void> {
    const eachKnownEmailOnce = () => this.users.createIndex({ email: 1 }, { name: EACH_KNOWN_EMAIL_ONCE, unique: true, partialFilterExpression: { email: { $gt: '' } } });
    const dropEveryEmailOnce = () => this.users.dropIndex(EVERY_EMAIL_ONCE).catch((dropping: unknown) => {
      if (!(dropping instanceof MongoServerError) || dropping.code !== INDEX_ALREADY_GONE) throw dropping;
    });
    try {
      await eachKnownEmailOnce();
    } catch (err) {
      if (!(err instanceof MongoServerError) || !INDEX_MADE_OTHERWISE.includes(Number(err.code))) throw err;
      await dropEveryEmailOnce();
      await eachKnownEmailOnce();
    }
    await dropEveryEmailOnce();
  }

  async ensureIndexes(): Promise<void> {
    await this.indexEmails();
    await this.users.createIndex({ 'signInLinks.issuer': 1, 'signInLinks.subject': 1 });
    await this.invites.createIndex({ codeHash: 1 });
    await this.pendingSignUps.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.passwordResets.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.twoFactorCodes.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.twoFactorCodes.createIndex({ ownerId: 1 });
    await this.rememberedBrowsers.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.rememberedBrowsers.createIndex({ ownerId: 1 });
    await this.sharesHeld.createIndex({ instanceId: 1, 'to.kind': 1, 'to.id': 1, personId: 1 });
    await this.sharesHeld.createIndex({ personId: 1 });
    await this.sharesHeld.createIndex({ ownerId: 1 });
    await keepWrittenDocuments(this.db(), ['securityMails']);
    await this.securityEvents.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.securityEvents.createIndex({ ownerId: 1, at: -1, _id: -1 });
    await this.securityEvents.createIndex({ 'koala.instanceId': 1, at: -1, _id: -1 });
    await this.mailsWaiting.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.mailsWaiting.createIndex({ ownerId: 1 });
    await this.seenBrowsers.createIndex({ ownerId: 1 });
  }

  async addSecurityEvent(event: SecurityEvent, tx?: Tx): Promise<void> {
    const { id, ...rest } = event;
    await this.securityEvents.insertOne({ _id: id, ...rest, expiresAt: keptUntil(event.at) }, sessionOf(tx));
  }

  async hasSecurityEvent(id: string, tx?: Tx): Promise<boolean> {
    return Boolean(await this.securityEvents.findOne({ _id: id }, { projection: { _id: 1 }, ...sessionOf(tx) }));
  }

  private async eventsWhere(filter: Record<string, unknown>, page: EventsPage): Promise<SecurityEvent[]> {
    const older = page.before ? { $or: [{ at: { $lt: page.before.at } }, { at: page.before.at, _id: { $lt: page.before.id } }] } : {};
    const found = await this.securityEvents.find({ ...filter, ...older }).sort({ at: -1, _id: -1 }).limit(page.limit).toArray();
    return found.map(({ _id, expiresAt: _expiresAt, ...rest }) => ({ id: _id, ...rest }) as unknown as SecurityEvent);
  }

  async securityEventOf(ownerId: string, id: string): Promise<SecurityEvent | undefined> {
    return (await this.eventsWhere({ _id: id, ownerId }, { limit: 1 }))[0];
  }

  securityEventsOf(ownerId: string, page: EventsPage): Promise<SecurityEvent[]> {
    return this.eventsWhere({ ownerId }, page);
  }

  signInsTo(instanceId: string, page: EventsPage): Promise<SecurityEvent[]> {
    return this.eventsWhere({ 'koala.instanceId': instanceId, kind: 'signed-in', $expr: { $ne: ['$ownerId', '$koala.ownerId'] } }, page);
  }

  async queueSecurityMail(mail: SecurityMail, tx?: Tx): Promise<void> {
    const { id, ...rest } = mail;
    await this.mailsWaiting.insertOne({ _id: id, ...rest }, sessionOf(tx));
  }

  async securityMails(): Promise<SecurityMail[]> {
    const found = await this.mailsWaiting.find({}).sort({ 'event.at': 1, _id: 1 }).toArray();
    return found.map(({ _id, ...rest }) => ({ id: _id, ...rest }) as unknown as SecurityMail);
  }

  async securityMailTried(id: string, tried: MailTried): Promise<void> {
    await this.mailsWaiting.updateOne({ _id: id }, {
      $inc: { attempts: 1 },
      $set: { lastTriedAt: tried.at, lastError: tried.error, ...(tried.refusedUntil ? { refused: true, expiresAt: tried.refusedUntil } : {}) },
    });
  }

  async securityMailSent(id: string): Promise<void> {
    await this.mailsWaiting.deleteOne({ _id: id });
  }

  watchNewSecurityMails(on: () => void): Watching {
    return watchWrites(() => this.mailsWaiting, { attempts: 0 }, () => on());
  }

  async browserSeen(ownerId: string, browser: string): Promise<BrowserSeen> {
    if (await this.seenBrowsers.findOne({ _id: seenBrowserId(ownerId, browser) })) return 'known';
    return await this.seenBrowsers.findOne({ ownerId }) ? 'new' : 'first';
  }

  async rememberSeenBrowser(ownerId: string, browser: string, at: string): Promise<void> {
    await this.seenBrowsers.updateOne({ _id: seenBrowserId(ownerId, browser) }, { $set: { ownerId, browser, lastAt: at }, $setOnInsert: { firstAt: at } }, { upsert: true });
  }

  async getInvites(): Promise<InviteMetadata[]> {
    return (await this.invites.find({}).toArray()).map(doc => fromDoc<InviteMetadata>(doc));
  }

  getInviteByCode(code: string): Promise<InviteMetadata | undefined> {
    return this.getInviteByHash(inviteCodeHash(code));
  }

  async getInviteByHash(codeHash: string): Promise<InviteMetadata | undefined> {
    const doc = await this.invites.findOne({ codeHash });
    return doc ? fromDoc<InviteMetadata>(doc) : undefined;
  }

  claimInvite(code: string, usedBy: string, usedAt: string): Promise<boolean> {
    return this.claimInviteByHash(inviteCodeHash(code), usedBy, usedAt);
  }

  claimInviteByHash(codeHash: string, usedBy: string, usedAt: string): Promise<boolean> {
    return this.spendInvite(codeHash, usedBy, usedAt, true);
  }

  joinByInvite(codeHash: string, personId: string, at: string): Promise<boolean> {
    return this.spendInvite(codeHash, personId, at, false);
  }

  private async spendInvite(codeHash: string, usedBy: string, usedAt: string, madeAccount: boolean): Promise<boolean> {
    const held = await this.invites.findOne({ codeHash });
    const share = held ? shareOf(fromDoc<InviteMetadata>(held), usedBy, usedAt) : undefined;
    if (!share && !madeAccount) return false;
    const claimed = await this.invites.updateOne({ codeHash, ...OPEN_INVITE }, { $set: { usedBy, usedAt, ...(share ? { makesAccount: madeAccount } : {}) } });
    if (claimed.modifiedCount !== 1) return false;
    if (share) await this.keepShare(share);
    return true;
  }

  private async keepShare(share: Share): Promise<void> {
    const { id, ...rest } = share;
    await this.sharesHeld.replaceOne({ _id: id }, rest, { upsert: true });
  }

  async withdrawInvite(inviteId: string, instanceId: string, to: SharedThing, at: string): Promise<boolean> {
    const on = to.kind === 'project' ? { 'project.instanceId': instanceId, 'project.projectId': to.id } : { 'app.instanceId': instanceId, 'app.app': to.id };
    const withdrawn = await this.invites.updateOne({ _id: inviteId, ...on, ...OPEN_INVITE }, { $set: { withdrawnAt: at } });
    return withdrawn.modifiedCount === 1;
  }

  async shares(of: SharesOf): Promise<Share[]> {
    return (await this.sharesHeld.find(sharesFilter(of)).sort({ _id: 1 }).toArray()).map((doc) => fromDoc<Share>(doc));
  }

  async setShareRole(key: ShareKey, share: ProjectShare): Promise<Share | undefined> {
    const kept = shareKept(share);
    const unset = SHARE_FIELDS.filter((field) => !(field in kept));
    const changed = await this.sharesHeld.findOneAndUpdate(
      { _id: shareId(key) },
      { ...(Object.keys(kept).length ? { $set: kept } : {}), ...(unset.length ? { $unset: Object.fromEntries(unset.map((field) => [field, ''])) } : {}) },
      { returnDocument: 'after' },
    );
    return changed ? fromDoc<Share>(changed) : undefined;
  }

  async removeShare(key: ShareKey): Promise<Share | undefined> {
    const removed = await this.sharesHeld.findOneAndDelete({ _id: shareId(key) });
    return removed ? fromDoc<Share>(removed) : undefined;
  }

  private async removeSharesWhere(of: SharesOf, also: Record<string, string> = {}): Promise<Share[]> {
    const shares = (await this.sharesHeld.find({ ...sharesFilter(of), ...also }).sort({ _id: 1 }).toArray()).map((doc) => fromDoc<Share>(doc));
    await this.sharesHeld.deleteMany({ _id: { $in: shares.map((share) => share.id) } });
    return shares;
  }

  async removeSharesToKoala(instanceId: string): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    const shares = (await this.sharesHeld.deleteMany({ instanceId })).deletedCount;
    if (shares) removed.shares = shares;
    const invites = (await this.invites.deleteMany({ $or: [{ 'project.instanceId': instanceId }, { 'app.instanceId': instanceId }] })).deletedCount;
    if (invites) removed.invites = invites;
    return removed;
  }

  removeSharesTo(instanceId: string, to: SharedThing): Promise<Share[]> {
    return this.removeSharesWhere({ instanceId, to });
  }

  removeSharesOf(instanceId: string, personId: string): Promise<Share[]> {
    return this.removeSharesWhere({ instanceId }, { personId });
  }

  async moveProjectMembersToShares(): Promise<{ moved: number }> {
    const before = (await this.projectMembersBefore.find({}).toArray()).map((doc) => fromDoc<ProjectMemberBefore>(doc));
    for (const member of before) await this.keepShare(shareFromMember(member));
    if (before.length) await this.projectMembersBefore.deleteMany({ _id: { $in: before.map((member) => member.id) } });
    return { moved: before.length };
  }

  async savePendingSignUp(pending: PendingSignUp): Promise<void> {
    const { id, ...rest } = pending;
    await this.pendingSignUps.replaceOne({ _id: id as never }, rest, { upsert: true });
  }

  async getPendingSignUp(id: string): Promise<PendingSignUp | undefined> {
    const doc = await this.pendingSignUps.findOne({ _id: id as never });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return { id: String(_id), ...rest } as PendingSignUp;
  }

  async wrongSignUpCode(id: string): Promise<number> {
    const doc = await this.pendingSignUps.findOneAndUpdate({ _id: id as never }, { $inc: { wrong: 1 } }, { returnDocument: 'after' });
    return typeof doc?.wrong === 'number' ? doc.wrong : Number.POSITIVE_INFINITY;
  }

  async newSignUpCode(id: string, codeHash: string, expiresAt: Date): Promise<boolean> {
    const sent = await this.pendingSignUps.updateOne({ _id: id as never, sent: { $lt: SIGN_UP_CODES_SENT } }, { $set: { codeHash, expiresAt }, $inc: { sent: 1 } });
    return sent.modifiedCount === 1;
  }

  async deletePendingSignUp(id: string): Promise<boolean> {
    return (await this.pendingSignUps.deleteOne({ _id: id as never })).deletedCount === 1;
  }

  async saveTwoFactorCode(code: TwoFactorCode): Promise<void> {
    const { id, ...rest } = code;
    await this.twoFactorCodes.replaceOne({ _id: id as never }, rest, { upsert: true });
  }

  async getTwoFactorCode(id: string): Promise<TwoFactorCode | undefined> {
    const doc = await this.twoFactorCodes.findOne({ _id: id as never });
    if (!doc) return undefined;
    return { id: String(doc._id), ownerId: String(doc.ownerId), codeHash: String(doc.codeHash), expiresAt: doc.expiresAt as Date };
  }

  async takeTwoFactorCode(id: string): Promise<boolean> {
    return (await this.twoFactorCodes.deleteOne({ _id: id as never })).deletedCount === 1;
  }

  async dropTwoFactorCodesOf(ownerId: string): Promise<void> {
    await this.twoFactorCodes.deleteMany({ ownerId });
  }

  async saveRememberedBrowser(browser: RememberedBrowser): Promise<void> {
    const { id, ...rest } = browser;
    await this.rememberedBrowsers.replaceOne({ _id: id as never }, rest, { upsert: true });
  }

  async getRememberedBrowser(id: string): Promise<RememberedBrowser | undefined> {
    const doc = await this.rememberedBrowsers.findOne({ _id: id as never });
    return doc ? { id: String(doc._id), ownerId: String(doc.ownerId), account: String(doc.account), expiresAt: doc.expiresAt as Date } : undefined;
  }

  async forgetBrowsersOf(ownerId: string, except?: string | undefined): Promise<void> {
    await this.rememberedBrowsers.deleteMany(except ? { ownerId, _id: { $ne: except as never } } : { ownerId });
  }

  async savePasswordReset(reset: PasswordReset): Promise<void> {
    const { id, ...rest } = reset;
    await this.passwordResets.replaceOne({ _id: id as never }, rest, { upsert: true });
  }

  async getPasswordReset(id: string): Promise<PasswordReset | undefined> {
    const doc = await this.passwordResets.findOne({ _id: id as never });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return { id: String(_id), ...rest } as PasswordReset;
  }

  async wrongResetCode(id: string): Promise<number> {
    const doc = await this.passwordResets.findOneAndUpdate({ _id: id as never }, { $inc: { wrong: 1 } }, { returnDocument: 'after' });
    return typeof doc?.wrong === 'number' ? doc.wrong : Number.POSITIVE_INFINITY;
  }

  async newResetCode(id: string, codeHash: string, expiresAt: Date): Promise<boolean> {
    const sent = await this.passwordResets.updateOne({ _id: id as never, sent: { $lt: RESET_CODES_SENT } }, { $set: { codeHash, expiresAt }, $inc: { sent: 1 } });
    return sent.modifiedCount === 1;
  }

  async deletePasswordReset(id: string, tx?: Tx): Promise<boolean> {
    return (await this.passwordResets.deleteOne({ _id: id as never }, sessionOf(tx))).deletedCount === 1;
  }

  async claimFirstAdmin(userId: string, at: string): Promise<boolean> {
    try {
      await this.invites.insertOne({ _id: FIRST_ADMIN_INVITE, id: FIRST_ADMIN_INVITE, createdBy: 'setup', createdAt: at, usedBy: userId, usedAt: at });
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return false;
      throw err;
    }
  }

  async hashInviteCodes(expiresAt: string): Promise<number> {
    let hashed = 0;
    for (const doc of await this.invites.find({ code: { $type: 'string' } }).toArray()) {
      const used = Boolean(doc.usedBy);
      await this.invites.updateOne({ _id: doc._id }, {
        $set: { codeHash: inviteCodeHash(String(doc.code)), ...(used || doc.expiresAt ? {} : { expiresAt }) },
        $unset: { code: '' },
      });
      hashed += 1;
    }
    return hashed;
  }

  async getInviteLimits(): Promise<Partial<InviteLimits> | undefined> {
    const doc = await this.db().collection('inviteLimits').findOne({ _id: 'limits' as never });
    if (!doc) return undefined;
    const { _id, ...limits } = doc;
    return limits as Partial<InviteLimits>;
  }

  async saveInviteLimits(limits: InviteLimits): Promise<void> {
    await this.db().collection('inviteLimits').replaceOne({ _id: 'limits' as never }, { accounts: limits.accounts, perHour: limits.perHour }, { upsert: true });
  }

  async saveInvite(invite: InviteMetadata): Promise<void> {
    const { _id, ...filter } = toDoc(invite);
    await this.invites.replaceOne({ _id: invite.id }, filter, { upsert: true });
  }

  async accountIds(ownerId: string): Promise<AccountIds> {
    const ids = async (name: string, field = '_id') =>
      (await this.db().collection(name).find({ ownerId }, { projection: { [field]: 1 } }).toArray()).map((doc) => String(doc[field]));
    const conversations = await this.conversations.find({ ownerId }, { projection: { _id: 1, liveTurn: 1 } }).toArray();
    const turns = (await this.turnLogs.distinct('turnId', { ownerId })) as string[];
    const live = conversations.map((doc) => (doc.liveTurn as { runId?: string } | undefined)?.runId).filter((id): id is string => typeof id === 'string');
    const projectIds = await ids('projects');
    return {
      runIds: [...new Set([...turns, ...live])],
      treeIds: await ids('trees'),
      conversationIds: conversations.map((doc) => String(doc._id)),
      proposalIds: await ids('planProposals'),
      projectIds,
      buildWorkflowIds: (await this.pipelineRuns.find({ projectId: { $in: projectIds }, status: { $in: ['queued', 'running'] } }, { projection: { temporalWorkflowId: 1 } }).toArray())
        .map((doc): unknown => doc.temporalWorkflowId).filter((id): id is string => typeof id === 'string'),
    };
  }

  async accountLeftovers(ownerId: string): Promise<Record<string, number>> {
    const left: Record<string, number> = {};
    const count = async (name: string, filter: Record<string, unknown>) => {
      const found = await this.db().collection(name).countDocuments(filter as never);
      if (found) left[name] = (left[name] ?? 0) + found;
    };
    for (const name of ACCOUNT_DATA.byOwner) await count(name, { ownerId });
    for (const name of [...ACCOUNT_DATA.byId, ACCOUNT_DATA.last]) await count(name, { _id: ownerId });
    await count('shares', { $or: [{ personId: ownerId }, { ownerId }] });
    return left;
  }

  async removeAccountRecords(ownerId: string, related: AccountRelated): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    const count = async (name: string, filter: Record<string, unknown>) => {
      const { deletedCount } = await this.db().collection(name).deleteMany(filter as never);
      if (deletedCount) removed[name] = (removed[name] ?? 0) + deletedCount;
    };
    if (related.watermarkKeys.length) await count('memoryWatermarks', { _id: { $in: [...related.watermarkKeys] } });
    if (related.projectIds.length) await count('pipelineRuns', { projectId: { $in: [...related.projectIds] } });
    await count('oidcArtifacts', { accountId: ownerId });
    await count('shares', { $or: [{ personId: ownerId }, { ownerId }] });
    for (const name of ACCOUNT_DATA.byOwner) await count(name, { ownerId });
    for (const name of ACCOUNT_DATA.byId) await count(name, { _id: ownerId });
    await count(ACCOUNT_DATA.last, { _id: ownerId });
    return removed;
  }

  async grantOperatorToAdmins(): Promise<number> {
    const moved = await this.users.updateMany({ isAdmin: true }, { $addToSet: { roles: 'operator' }, $unset: { isAdmin: '' } });
    await this.users.updateMany({ isAdmin: { $exists: true } }, { $unset: { isAdmin: '' } });
    return moved.modifiedCount;
  }

  async getUsers(): Promise<UserMetadata[]> {
    return (await this.users.find({}).toArray()).map(doc => fromDoc<UserMetadata>(doc));
  }

  async saveUser(user: UserMetadata, tx?: Tx): Promise<void> {
    const { _id, ...filter } = toDoc(user);
    await this.users.replaceOne({ _id: user.id }, filter, { upsert: true, ...sessionOf(tx) });
  }

  async savePersonFromRoot(person: Pick<UserMetadata, 'id' | 'email'>, at: string): Promise<void> {
    await this.users.updateMany({ email: person.email, _id: { $ne: person.id } }, [
      { $set: { formerEmails: { $concatArrays: [['$email'], { $ifNull: ['$formerEmails', []] }] }, email: '' } },
    ]);
    const email = { $literal: person.email };
    const heldEmail = { $ifNull: ['$email', null] };
    const asHeldOr = (field: string, first: unknown) => ({ $cond: [{ $eq: [heldEmail, null] }, first, `$${field}`] });
    const emailsBefore = { $filter: { input: { $concatArrays: [['$email'], { $ifNull: ['$formerEmails', []] }] }, cond: { $not: [{ $in: ['$$this', ['', email]] }] } } };
    await this.users.updateOne({ _id: person.id }, [{
      $set: {
        email,
        emailVerified: true,
        formerEmails: { $cond: [{ $in: [heldEmail, [null, email]] }, '$formerEmails', emailsBefore] },
        everyEmailKept: asHeldOr('everyEmailKept', true),
        twoFactorEnabled: asHeldOr('twoFactorEnabled', false),
        createdAt: asHeldOr('createdAt', { $literal: at }),
      },
    }], { upsert: true });
  }

  async saveUserList(users: UserMetadata[]): Promise<void> {
    await this.users.deleteMany({});
    if (users.length > 0) {
      await this.users.insertMany(users.map((user) => ({ ...toDoc(user), _id: user.id })));
    }
  }

  async getUserByEmail(email: string): Promise<UserMetadata | undefined> {
    const wanted = email.trim().toLowerCase();
    const doc = wanted ? await this.users.findOne({ email: wanted }) : null;
    return doc ? fromDoc<UserMetadata>(doc) : undefined;
  }

  async getUserBySignInLink(issuer: string, subject: string): Promise<UserMetadata | undefined> {
    const doc = await this.users.findOne({ signInLinks: { $elemMatch: { issuer, subject } } });
    return doc ? fromDoc<UserMetadata>(doc) : undefined;
  }

  async dropGitHubCredentials(): Promise<number> {
    return (await this.users.updateMany({ 'credentials.github': { $exists: true } }, { $unset: { 'credentials.github': '' } })).modifiedCount;
  }

  async forgetDefaultModels(modelIds: readonly string[]): Promise<void> {
    if (modelIds.length) await this.users.updateMany({ defaultModelId: { $in: [...modelIds] } }, { $unset: { defaultModelId: '' } });
  }

  async getUserById(id: string, tx?: Tx): Promise<UserMetadata | undefined> {
    const doc = await this.users.findOne({ _id: id }, sessionOf(tx));
    return doc ? fromDoc<UserMetadata>(doc) : undefined;
  }

  async deleteUser(id: string): Promise<void> {
    await this.users.deleteOne({ _id: id });
  }
}
