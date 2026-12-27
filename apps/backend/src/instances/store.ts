import type { AreaStore } from '../platform/index.js';
import { MongoServerError, type Collection, type Db } from 'mongodb';
import { fieldChanges } from '../platform/lib/collection.js';
import { keepWrittenDocuments, watchDeletes, watchDocument, watchWrites, type Watching } from '../platform/lib/change-streams.js';
import type { AppAccountRow } from './lib/app-account-rows.js';
import { stampServed, type InstanceRecord } from './lib/instances.js';
import type { InstanceRelease, Withdrawal } from './lib/instance-updates.js';
import { extendedPayload, keptRootSession, REGISTERING_FIELD, registeringOf, type AppOAuthClient, type AppSignInClientUpdate, type RegisteringClient, type SignInKey } from './lib/oidc.js';
import type { LogoutDelivery } from './lib/sign-in-state.js';
import type { InstanceWatchRecord, Reach } from './lib/instance-watch.js';
import type { DependencyCheck, DependencyFinding } from './lib/dependency-findings.js';

export interface InstancesStore extends AreaStore {
  dropJoinTokens(): Promise<number>;
  getInstances(ownerId?: string): Promise<InstanceRecord[]>;
  saveInstance(instance: InstanceRecord): Promise<void>;
  updateInstall(instanceId: string, installId: string, fields: Record<string, unknown>): Promise<boolean>;
  watchInstalls(on: (instance: InstanceRecord) => void): Watching;
  followInstance(instanceId: string, on: (instance: InstanceRecord | undefined) => void): Watching;
  watchInstanceRemovals(on: (instanceId: string) => void): Watching;
  deleteInstance(id: string): Promise<Record<string, number>>;
  getReleases(): Promise<InstanceRelease[]>;
  recordRelease(release: InstanceRelease): Promise<InstanceRelease>;
  saveSignInKey(instanceId: string, key: SignInKey): Promise<boolean>;
  oidcUpsert(model: string, id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void>;
  oidcFind(model: string, id: string): Promise<Record<string, unknown> | undefined>;
  oidcFindBy(model: string, field: 'uid' | 'userCode', value: string): Promise<Record<string, unknown> | undefined>;
  oidcExtend(model: string, id: string, seconds: number): Promise<boolean>;
  oidcConsume(model: string, id: string): Promise<void>;
  oidcDestroy(model: string, id: string): Promise<void>;
  oidcTake(model: string, id: string): Promise<Record<string, unknown> | undefined>;
  oidcRevokeGrant(grantId: string): Promise<void>;
  oidcForgetAccount(accountId: string, keepRootSid?: string): Promise<string[]>;
  oidcGrantsOf(accountId: string): Promise<Record<string, unknown>[]>;
  oidcBindRegistration(code: string, client: RegisteringClient & { ownerId: string }): Promise<void>;
  oidcTakeRegistration(code: string): Promise<RegisteringClient | undefined>;
  enqueueLogout(delivery: LogoutDelivery): Promise<void>;
  pendingLogouts(): Promise<LogoutDelivery[]>;
  logoutDelivered(id: string): Promise<void>;
  logoutFailed(id: string, error: string, at: string): Promise<void>;
  takeLogoutToken(jti: string, until: Date): Promise<boolean>;
  getWatches(): Promise<InstanceWatchRecord[]>;
  getWatch(instanceId: string): Promise<InstanceWatchRecord | undefined>;
  saveReach(instance: { id: string; ownerId: string }, reach: Reach): Promise<void>;
  savePresence(instance: { id: string; ownerId: string }, presence: boolean): Promise<void>;
  saveNotifyWhenUnreachable(instance: { id: string; ownerId: string }, on: boolean): Promise<void>;
  deleteWatch(instanceId: string): Promise<void>;
  getDependencyFindings(): Promise<DependencyFinding[]>;
  saveDependencyFindings(findings: readonly DependencyFinding[]): Promise<void>;
  getDependencyCheck(): Promise<DependencyCheck | undefined>;
  saveDependencyCheck(check: DependencyCheck): Promise<void>;
  withdrawRelease(imageTag: string, withdrawal: Withdrawal | undefined): Promise<void>;
  withdrawalTold(key: string): Promise<boolean>;
  recordWithdrawalTold(key: string, ownerId: string, at: string): Promise<void>;
  getAppClients(instanceId: string, deploymentId?: string): Promise<AppOAuthClient[]>;
  getAppClient(clientId: string): Promise<AppOAuthClient | undefined>;
  saveAppClient(client: AppOAuthClient): Promise<void>;
  updateAppSignInClient(clientId: string, update: AppSignInClientUpdate): Promise<boolean>;
  deleteAppClient(clientId: string): Promise<boolean>;
  deleteDeploymentAppClients(instanceId: string, deploymentId: string): Promise<number>;
  deleteOwnerApiClients(ownerId: string): Promise<number>;
  countOwnerApiClients(ownerId: string): Promise<number>;
  getAppAccounts(): Promise<AppAccountRow[]>;
  saveAppAccount(row: AppAccountRow): Promise<boolean>;
  deleteAppAccounts(deploymentId: string): Promise<number>;
  watchAppAccounts(on: (deploymentId: string) => void): Watching;
}

type AppAccountDoc = Omit<AppAccountRow, 'id'> & { _id: string };

const asStored = (doc: Record<string, unknown> | null): Record<string, unknown> | undefined =>
  doc && typeof doc.payload === 'string' ? JSON.parse(doc.payload) as Record<string, unknown> : undefined;

export const RETIRED_JOIN_TOKENS = 'instanceJoinTokens';

const REGISTRATION_MODEL = 'InitialAccessToken';

export class MongoInstancesStore implements InstancesStore {
  constructor(private readonly db: () => Db) {}

  private get instanceRegistry(): Collection {
    return this.db().collection('instances');
  }

  private get releases(): Collection {
    return this.db().collection('instanceReleases');
  }

  private get oidcArtifacts(): Collection {
    return this.db().collection('oidcArtifacts');
  }

  private get logoutDeliveries(): Collection {
    return this.db().collection('logoutDeliveries');
  }

  private get appOAuthClients(): Collection {
    return this.db().collection('appOAuthClients');
  }

  async ensureIndexes(): Promise<void> {
    await keepWrittenDocuments(this.db(), ['instances', 'appAccounts']);
    await this.appAccounts.createIndex({ deploymentId: 1 });
    await this.appAccounts.createIndex({ ownerId: 1 });
    await this.instanceRegistry.createIndex({ ownerId: 1 });
    await this.instanceRegistry.createIndex({ name: 1 }, { unique: true, partialFilterExpression: { name: { $type: 'string' } } });
    await this.oidcArtifacts.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.oidcArtifacts.createIndex({ grantId: 1 });
    await this.oidcArtifacts.createIndex({ accountId: 1 });
    await this.oidcArtifacts.createIndex({ model: 1, uid: 1 });
    await this.oidcArtifacts.createIndex({ model: 1, userCode: 1 });
    await this.appOAuthClients.createIndex({ instanceId: 1, deploymentId: 1 });
    await this.appOAuthClients.createIndex({ ownerId: 1 });
  }

  async dropJoinTokens(): Promise<number> {
    const [found] = await this.db().listCollections({ name: RETIRED_JOIN_TOKENS }, { nameOnly: true }).toArray();
    if (!found) return 0;
    const rows = await this.db().collection(RETIRED_JOIN_TOKENS).countDocuments();
    await this.db().dropCollection(RETIRED_JOIN_TOKENS);
    return rows;
  }

  async getInstances(ownerId?: string): Promise<InstanceRecord[]> {
    const docs = await this.instanceRegistry.find(ownerId ? { ownerId } : {}).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as InstanceRecord);
  }

  async saveInstance(instance: InstanceRecord): Promise<void> {
    await this.instanceRegistry.replaceOne({ _id: instance.id as never }, stampServed(instance), { upsert: true });
  }

  async updateInstall(instanceId: string, installId: string, fields: Record<string, unknown>): Promise<boolean> {
    const changed = await this.instanceRegistry.updateOne({ _id: instanceId as never, 'install.id': installId }, fieldChanges(fields));
    if (changed.matchedCount === 0) return false;
    if (fields.status === 'ready' && typeof fields.updatedAt === 'string') {
      await this.instanceRegistry.updateOne({ _id: instanceId as never, servedAt: { $exists: false } }, { $set: { servedAt: fields.updatedAt } });
    }
    return true;
  }

  watchInstalls(on: (instance: InstanceRecord) => void): Watching {
    return watchWrites(() => this.instanceRegistry, { install: { $exists: true } }, ({ _id, ...rest }) => on(rest as unknown as InstanceRecord));
  }

  followInstance(instanceId: string, on: (instance: InstanceRecord | undefined) => void): Watching {
    return watchDocument(() => this.instanceRegistry, instanceId, (doc) => {
      if (!doc) return on(undefined);
      const { _id, ...rest } = doc;
      on(rest as unknown as InstanceRecord);
    });
  }

  watchInstanceRemovals(on: (instanceId: string) => void): Watching {
    return watchDeletes(() => this.instanceRegistry, (id) => on(String(id)));
  }

  async deleteInstance(id: string): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    const count = (name: string, deleted: number) => {
      if (deleted) removed[name] = (removed[name] ?? 0) + deleted;
    };
    const clientIds = [id, ...(await this.appOAuthClients.find({ instanceId: id }, { projection: { _id: 1 } }).toArray()).map((doc) => String(doc._id))];
    const grantIds = (await this.oidcArtifacts.find({ model: 'Grant' }).toArray())
      .filter((doc) => clientIds.includes(String(asStored(doc)?.clientId)))
      .map((doc) => String(doc._id).slice('Grant:'.length));
    if (grantIds.length) count('oidcArtifacts', (await this.oidcArtifacts.deleteMany({ $or: [{ grantId: { $in: grantIds } }, { _id: { $in: grantIds.map((grantId) => `Grant:${grantId}`) as never[] } }] })).deletedCount);
    count('logoutDeliveries', (await this.logoutDeliveries.deleteMany({ clientId: { $in: clientIds } })).deletedCount);
    count('appOAuthClients', (await this.appOAuthClients.deleteMany({ instanceId: id })).deletedCount);
    await this.deleteWatch(id);
    count('instances', (await this.instanceRegistry.deleteOne({ _id: id as never })).deletedCount);
    return removed;
  }

  private get watches(): Collection {
    return this.db().collection('instanceWatches');
  }

  async getWatches(): Promise<InstanceWatchRecord[]> {
    return (await this.watches.find({}).toArray()).map(({ _id, ownerId: _owner, ...rest }) => ({ instanceId: String(_id), ...rest }) as InstanceWatchRecord);
  }

  async getWatch(instanceId: string): Promise<InstanceWatchRecord | undefined> {
    const doc = await this.watches.findOne({ _id: instanceId as never });
    if (!doc) return undefined;
    const { _id, ownerId: _owner, ...rest } = doc;
    return { instanceId, ...rest } as InstanceWatchRecord;
  }

  async saveReach(instance: { id: string; ownerId: string }, reach: Reach): Promise<void> {
    await this.watches.updateOne({ _id: instance.id as never }, { $set: { reach, ownerId: instance.ownerId } }, { upsert: true });
  }

  async savePresence(instance: { id: string; ownerId: string }, presence: boolean): Promise<void> {
    await this.watches.updateOne({ _id: instance.id as never }, { $set: { presence, ownerId: instance.ownerId } }, { upsert: true });
  }

  async saveNotifyWhenUnreachable(instance: { id: string; ownerId: string }, on: boolean): Promise<void> {
    await this.watches.updateOne({ _id: instance.id as never }, { $set: { notifyWhenUnreachable: on, ownerId: instance.ownerId } }, { upsert: true });
  }

  async deleteWatch(instanceId: string): Promise<void> {
    await this.watches.deleteOne({ _id: instanceId as never });
  }

  async getReleases(): Promise<InstanceRelease[]> {
    const docs = await this.releases.find({}).toArray();
    return docs.map(({ _id, ...rest }) => ({ imageTag: _id as unknown as string, ...rest }) as InstanceRelease);
  }

  async withdrawalTold(key: string): Promise<boolean> {
    return (await this.db().collection('releaseWithdrawalNotices').countDocuments({ _id: key as never }, { limit: 1 })) > 0;
  }

  async recordWithdrawalTold(key: string, ownerId: string, at: string): Promise<void> {
    await this.db().collection('releaseWithdrawalNotices').updateOne({ _id: key as never }, { $setOnInsert: { ownerId, at } }, { upsert: true });
  }

  async getAppClients(instanceId: string, deploymentId?: string): Promise<AppOAuthClient[]> {
    const filter = deploymentId ? { instanceId, deploymentId } : { instanceId };
    const docs = await this.appOAuthClients.find(filter).toArray();
    return docs.map(({ _id, ...rest }) => ({ clientId: String(_id), ...rest }) as AppOAuthClient);
  }

  async getAppClient(clientId: string): Promise<AppOAuthClient | undefined> {
    const doc = await this.appOAuthClients.findOne({ _id: clientId as never });
    if (!doc) return undefined;
    const { _id, ...rest } = doc as Record<string, unknown>;
    return { clientId: String(_id), ...rest } as AppOAuthClient;
  }

  async saveAppClient(client: AppOAuthClient): Promise<void> {
    const { clientId, ...rest } = client;
    await this.appOAuthClients.replaceOne({ _id: clientId as never }, rest, { upsert: true });
  }

  async updateAppSignInClient(clientId: string, update: AppSignInClientUpdate): Promise<boolean> {
    const optional = { projectId: update.projectId, backchannelLogoutUri: update.backchannelLogoutUri };
    const set = Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined));
    const unset = Object.fromEntries(Object.entries(optional).filter(([, value]) => value === undefined).map(([field]) => [field, '']));
    const result = await this.appOAuthClients.updateOne({ _id: clientId as never }, { $set: { redirectUris: update.redirectUris, ...set }, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    return result.matchedCount > 0;
  }

  async deleteAppClient(clientId: string): Promise<boolean> {
    const result = await this.appOAuthClients.deleteOne({ _id: clientId as never });
    return result.deletedCount > 0;
  }

  async deleteDeploymentAppClients(instanceId: string, deploymentId: string): Promise<number> {
    const result = await this.appOAuthClients.deleteMany({ instanceId, deploymentId });
    return result.deletedCount;
  }

  private get appAccounts(): Collection<AppAccountDoc> {
    return this.db().collection('appAccounts');
  }

  async getAppAccounts(): Promise<AppAccountRow[]> {
    return (await this.appAccounts.find({}).sort({ _id: 1 }).toArray()).map(({ _id, ...row }) => ({ ...row, id: _id }));
  }

  async saveAppAccount(row: AppAccountRow): Promise<boolean> {
    const { id, ...fields } = row;
    const next = { ...fields, version: row.version + 1 };
    if (row.version > 0) return (await this.appAccounts.replaceOne({ _id: id, version: row.version }, next)).matchedCount === 1;
    try {
      await this.appAccounts.insertOne({ _id: id, ...next });
      return true;
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) return false;
      throw err;
    }
  }

  async deleteAppAccounts(deploymentId: string): Promise<number> {
    return (await this.appAccounts.deleteMany({ deploymentId })).deletedCount;
  }

  watchAppAccounts(on: (deploymentId: string) => void): Watching {
    return watchWrites(() => this.appAccounts, { failed: { $exists: false }, $or: [{ admitting: true }, { owed: { $ne: {} } }] }, (row) => on(row.deploymentId));
  }

  async deleteOwnerApiClients(ownerId: string): Promise<number> {
    const result = await this.appOAuthClients.deleteMany({ ownerId, kind: 'app-api' });
    return result.deletedCount;
  }

  async countOwnerApiClients(ownerId: string): Promise<number> {
    return this.appOAuthClients.countDocuments({ ownerId, kind: 'app-api' });
  }

  async withdrawRelease(imageTag: string, withdrawal: Withdrawal | undefined): Promise<void> {
    await this.releases.updateOne({ _id: imageTag as never }, withdrawal ? { $set: { withdrawn: withdrawal } } : { $unset: { withdrawn: '' } });
  }

  async recordRelease(release: InstanceRelease): Promise<InstanceRelease> {
    const { imageTag, servedAt, ...rest } = release;
    const doc = await this.releases.findOneAndUpdate(
      { _id: imageTag as never },
      { ...fieldChanges({ notes: undefined, hotfix: undefined, digest: undefined, chartSha256: undefined, dataVersion: undefined, ...rest }), $setOnInsert: { servedAt } },
      { upsert: true, returnDocument: 'after' },
    );
    const { _id, ...stored } = doc as Record<string, unknown>;
    return { imageTag, ...stored } as InstanceRelease;
  }

  async saveSignInKey(instanceId: string, key: SignInKey): Promise<boolean> {
    const updated = await this.instanceRegistry.updateOne({ _id: instanceId as never }, { $set: { signIn: key } });
    return updated.matchedCount > 0;
  }

  async oidcUpsert(model: string, id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void> {
    const indexed = {
      model,
      payload: JSON.stringify(payload),
      ...(typeof payload.grantId === 'string' ? { grantId: payload.grantId } : {}),
      ...(typeof payload.uid === 'string' ? { uid: payload.uid } : {}),
      ...(typeof payload.userCode === 'string' ? { userCode: payload.userCode } : {}),
      ...(typeof payload.accountId === 'string' ? { accountId: payload.accountId } : {}),
      ...(typeof expiresIn === 'number' ? { expiresAt: new Date(Date.now() + expiresIn * 1000) } : {}),
    };
    await this.oidcArtifacts.replaceOne({ _id: `${model}:${id}` as never }, indexed, { upsert: true });
  }

  async oidcFind(model: string, id: string): Promise<Record<string, unknown> | undefined> {
    return asStored(await this.oidcArtifacts.findOne({ _id: `${model}:${id}` as never }));
  }

  async oidcFindBy(model: string, field: 'uid' | 'userCode', value: string): Promise<Record<string, unknown> | undefined> {
    return asStored(await this.oidcArtifacts.findOne({ model, [field]: value }));
  }

  async oidcExtend(model: string, id: string, seconds: number): Promise<boolean> {
    const _id = `${model}:${id}` as never;
    const held = await this.oidcArtifacts.findOne({ _id });
    const extended = extendedPayload(asStored(held), seconds, Date.now());
    if (!extended) return false;
    const { matchedCount } = await this.oidcArtifacts.updateOne({ _id, payload: held!.payload }, { $set: { payload: JSON.stringify(extended), expiresAt: new Date(Date.now() + seconds * 1000) } });
    return matchedCount > 0;
  }

  async oidcConsume(model: string, id: string): Promise<void> {
    const found = await this.oidcFind(model, id);
    if (!found) return;
    await this.oidcArtifacts.updateOne({ _id: `${model}:${id}` as never }, { $set: { payload: JSON.stringify({ ...found, consumed: Math.floor(Date.now() / 1000) }) } });
  }

  async oidcDestroy(model: string, id: string): Promise<void> {
    await this.oidcArtifacts.deleteOne({ _id: `${model}:${id}` as never });
  }

  async oidcTake(model: string, id: string): Promise<Record<string, unknown> | undefined> {
    return asStored(await this.oidcArtifacts.findOneAndDelete({ _id: `${model}:${id}` as never }));
  }

  async oidcRevokeGrant(grantId: string): Promise<void> {
    await this.oidcArtifacts.deleteMany({ grantId });
    await this.oidcArtifacts.deleteOne({ _id: `Grant:${grantId}` as never });
  }

  async oidcGrantsOf(accountId: string): Promise<Record<string, unknown>[]> {
    return (await this.oidcArtifacts.find({ model: 'Grant', accountId }).toArray()).map((grant) => asStored(grant)).filter((grant): grant is Record<string, unknown> => grant !== undefined);
  }

  async oidcBindRegistration(code: string, client: RegisteringClient & { ownerId: string }): Promise<void> {
    const field = REGISTERING_FIELD[client.kind];
    await this.oidcArtifacts.deleteMany({ model: REGISTRATION_MODEL, [field]: client.id, _id: { $ne: `${REGISTRATION_MODEL}:${code}` as never } });
    await this.oidcArtifacts.updateOne({ _id: `${REGISTRATION_MODEL}:${code}` as never }, { $set: { [field]: client.id, accountId: client.ownerId } });
  }

  async oidcTakeRegistration(code: string): Promise<RegisteringClient | undefined> {
    const taken = await this.oidcArtifacts.findOneAndDelete({ _id: `${REGISTRATION_MODEL}:${code}` as never, $or: [{ instanceId: { $exists: true } }, { deviceId: { $exists: true } }] });
    return registeringOf(taken ?? undefined);
  }

  async oidcForgetAccount(accountId: string, keepRootSid?: string): Promise<string[]> {
    const sessions = keepRootSid ? await this.oidcArtifacts.find({ model: 'Session', accountId }).toArray() : [];
    const keep = keptRootSession(sessions.map((session) => ({ id: String(session._id), payload: asStored(session) })), keepRootSid);
    const grants = (await this.oidcArtifacts.find({ model: 'Grant', accountId }).toArray()).filter((grant) => String(grant._id) !== keep?.grant);
    const grantIds = grants.map((grant) => String(grant._id).slice('Grant:'.length));
    const clientIds = grants.map((grant) => asStored(grant)?.clientId).filter((id): id is string => typeof id === 'string');
    const kept = keep ? [keep.session, keep.grant] : [];
    await this.oidcArtifacts.deleteMany({ _id: { $nin: kept as never[] }, $or: [{ accountId, ...(keep ? { grantId: { $ne: keep.grantId } } : {}) }, { grantId: { $in: grantIds } }] });
    return [...new Set(clientIds)];
  }

  async enqueueLogout(delivery: LogoutDelivery): Promise<void> {
    await this.logoutDeliveries.replaceOne({ _id: delivery.id as never }, { ...delivery }, { upsert: true });
  }

  async pendingLogouts(): Promise<LogoutDelivery[]> {
    const docs = await this.logoutDeliveries.find({}).sort({ revokedAt: 1 }).toArray();
    return docs.map(({ _id, ...rest }) => ({ id: String(_id), ...rest }) as LogoutDelivery);
  }

  async logoutDelivered(id: string): Promise<void> {
    await this.logoutDeliveries.deleteOne({ _id: id as never });
  }

  async logoutFailed(id: string, error: string, at: string): Promise<void> {
    await this.logoutDeliveries.updateOne({ _id: id as never }, { $set: { lastError: error, lastTriedAt: at }, $inc: { attempts: 1 } });
  }

  async takeLogoutToken(jti: string, until: Date): Promise<boolean> {
    try {
      await this.oidcArtifacts.insertOne({ _id: `LogoutTaken:${jti}` as never, model: 'LogoutTaken', payload: '{}', expiresAt: until });
      return true;
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) return false;
      throw err;
    }
  }

  async getDependencyFindings(): Promise<DependencyFinding[]> {
    const docs = await this.db().collection('dependencyFindings').find({}).toArray();
    return docs.map(({ _id, ...rest }) => ({ key: _id as unknown as string, ...rest }) as DependencyFinding);
  }

  async saveDependencyFindings(findings: readonly DependencyFinding[]): Promise<void> {
    const collection = this.db().collection('dependencyFindings');
    const keys = findings.map((finding) => finding.key);
    await collection.deleteMany({ _id: { $nin: keys as never[] } });
    for (const { key, ...rest } of findings) await collection.replaceOne({ _id: key as never }, rest, { upsert: true });
  }

  async getDependencyCheck(): Promise<DependencyCheck | undefined> {
    const doc = await this.db().collection('dependencyChecks').findOne({ _id: 'latest' as never });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return rest as unknown as DependencyCheck;
  }

  async saveDependencyCheck(check: DependencyCheck): Promise<void> {
    await this.db().collection('dependencyChecks').replaceOne({ _id: 'latest' as never }, { ...check }, { upsert: true });
  }
}
