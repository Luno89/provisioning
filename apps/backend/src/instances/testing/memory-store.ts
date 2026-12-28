import { asStored } from '../../platform/testing/as-stored.js';
import { collectionIn, copied, type Collections } from '../../platform/testing/memory-records.js';
import { newlyAsked, type AppAccountRow } from '../lib/app-account-rows.js';
import { stampServed, type InstanceRecord } from '../lib/instances.js';
import type { InstanceRelease, Withdrawal } from '../lib/instance-updates.js';
import { extendedPayload, keptRootSession,REGISTERING_FIELD, registeringOf, type AppOAuthClient, type AppSignInClientUpdate, type RegisteringClient, type SignInKey } from '../lib/oidc.js';
import type { LogoutDelivery } from '../lib/sign-in-state.js';
import type { InstanceWatchRecord, Reach } from '../lib/instance-watch.js';
import type { DependencyCheck, DependencyFinding } from '../lib/dependency-findings.js';
import type { InstancesStore } from '../store.js';
import type { Watching } from '../../platform/lib/change-streams.js';

type Fields = Record<string, unknown>;

const duplicateKey = (what: string): Error => Object.assign(new Error(`E11000 duplicate key error: ${what}`), { code: 11000 });

interface Artifact {
  model: string;
  payload: string;
  grantId?: string;
  uid?: string;
  userCode?: string;
  accountId?: string;
  instanceId?: string;
  deviceId?: string;
}


interface StoredWatch { ownerId: string; reach?: Reach; presence?: boolean; notifyWhenUnreachable?: boolean }

const RELEASE_FIELDS = ['notes', 'hotfix', 'digest', 'chartSha256', 'dataVersion'] as const;

export class MemoryInstancesStore implements InstancesStore {
  private readonly instances: Map<string, InstanceRecord>;
  private readonly watches: Map<string, StoredWatch>;
  private readonly releases = new Map<string, Fields>();
  private readonly artifacts: Map<string, Artifact>;
  private readonly logouts: Map<string, LogoutDelivery>;
  private readonly logoutsTaken = new Set<string>();
  private readonly findings = new Map<string, Omit<DependencyFinding, 'key'>>();
  private check: DependencyCheck | undefined;
  private readonly withdrawalNotices: Map<string, { ownerId: string; at: string }>;
  private readonly appClients: Map<string, AppOAuthClient>;
  private readonly installWatchers = new Set<(instance: InstanceRecord) => void>();
  private readonly removalWatchers = new Set<(instanceId: string) => void>();
  private readonly followers = new Map<string, Set<(instance: InstanceRecord | undefined) => void>>();

  private readonly appAccounts: Map<string, AppAccountRow>;
  private readonly appAccountWatchers = new Set<(deploymentId: string) => void>();

  constructor(collections: Collections = new Map()) {
    this.appAccounts = collectionIn<AppAccountRow>(collections, 'appAccounts');
    this.instances = collectionIn<InstanceRecord>(collections, 'instances');
    this.watches = collectionIn<StoredWatch>(collections, 'instanceWatches');
    this.artifacts = collectionIn<Artifact>(collections, 'oidcArtifacts');
    this.withdrawalNotices = collectionIn<{ ownerId: string; at: string }>(collections, 'releaseWithdrawalNotices');
    this.appClients = collectionIn<AppOAuthClient>(collections, 'appOAuthClients');
    this.logouts = collectionIn<LogoutDelivery>(collections, 'logoutDeliveries');
  }

  async ensureIndexes(): Promise<void> {}

  async dropJoinTokens(): Promise<number> {
    return 0;
  }

  async getInstances(ownerId?: string): Promise<InstanceRecord[]> {
    return [...this.instances.values()].filter((instance) => !ownerId || instance.ownerId === ownerId).map(copied);
  }

  async saveInstance(instance: InstanceRecord): Promise<void> {
    if (typeof instance.name === 'string') {
      const taken = [...this.instances.values()].some((other) => other.id !== instance.id && other.name === instance.name);
      if (taken) throw duplicateKey(`name: "${instance.name}"`);
    }
    const stored = asStored(copied(stampServed(instance)));
    this.instances.set(instance.id, stored);
    if (stored.install) for (const watcher of this.installWatchers) queueMicrotask(() => watcher(copied(stored)));
    this.written(instance.id);
  }

  private written(instanceId: string): void {
    const now = this.instances.get(instanceId);
    for (const follower of this.followers.get(instanceId) ?? []) queueMicrotask(() => follower(now ? copied(now) : undefined));
  }

  watchInstanceRemovals(on: (instanceId: string) => void): Watching {
    this.removalWatchers.add(on);
    return { ready: Promise.resolve(), close: async () => { this.removalWatchers.delete(on); } };
  }

  followInstance(instanceId: string, on: (instance: InstanceRecord | undefined) => void): Watching {
    const following = this.followers.get(instanceId) ?? new Set();
    following.add(on);
    this.followers.set(instanceId, following);
    return { ready: Promise.resolve(), close: async () => { following.delete(on); } };
  }

  async updateInstall(instanceId: string, installId: string, fields: Record<string, unknown>): Promise<boolean> {
    const found = this.instances.get(instanceId);
    if (!found?.install || found.install.id !== installId) return false;
    const next = copied(found) as unknown as Record<string, unknown>;
    for (const [path, value] of Object.entries(fields)) {
      const steps = path.split('.');
      const key = steps.pop()!;
      const holder = steps.reduce((within, step) => (within[step] ??= {}) as Record<string, unknown>, next);
      if (value === undefined) delete holder[key];
      else holder[key] = copied(value);
    }
    if (fields.status === 'ready' && typeof fields.updatedAt === 'string' && next.servedAt === undefined) next.servedAt = fields.updatedAt;
    const stored = asStored(next as unknown as InstanceRecord);
    this.instances.set(instanceId, stored);
    for (const watcher of this.installWatchers) queueMicrotask(() => watcher(copied(stored)));
    this.written(instanceId);
    return true;
  }

  watchInstalls(on: (instance: InstanceRecord) => void): Watching {
    this.installWatchers.add(on);
    return { ready: Promise.resolve(), close: async () => { this.installWatchers.delete(on); } };
  }

  async deleteInstance(id: string): Promise<Record<string, number>> {
    const removed: Record<string, number> = {};
    const count = (name: string, deleted: number) => {
      if (deleted) removed[name] = (removed[name] ?? 0) + deleted;
    };
    const apps = [...this.appClients.entries()].filter(([, client]) => client.instanceId === id).map(([clientId]) => clientId);
    const clientIds = [id, ...apps];
    const grantIds = [...this.artifacts.entries()]
      .filter(([, artifact]) => artifact.model === 'Grant' && clientIds.includes(String((JSON.parse(artifact.payload) as { clientId?: unknown }).clientId)))
      .map(([key]) => key.slice('Grant:'.length));
    count('oidcArtifacts', [...this.artifacts.entries()].filter(([key, artifact]) => (artifact.grantId !== undefined && grantIds.includes(artifact.grantId)) || grantIds.some((grantId) => key === `Grant:${grantId}`)).filter(([key]) => this.artifacts.delete(key)).length);
    count('logoutDeliveries', [...this.logouts.entries()].filter(([, logout]) => clientIds.includes(logout.clientId)).filter(([key]) => this.logouts.delete(key)).length);
    count('appOAuthClients', apps.filter((clientId) => this.appClients.delete(clientId)).length);
    await this.deleteWatch(id);
    const was = this.instances.delete(id);
    count('instances', was ? 1 : 0);
    this.written(id);
    if (was) for (const watcher of this.removalWatchers) queueMicrotask(() => watcher(id));
    return removed;
  }

  async getWatches(): Promise<InstanceWatchRecord[]> {
    return [...this.watches].map(([instanceId, { ownerId: _owner, ...rest }]) => ({ instanceId, ...copied(rest) }) as InstanceWatchRecord);
  }

  async getWatch(instanceId: string): Promise<InstanceWatchRecord | undefined> {
    const watch = this.watches.get(instanceId);
    if (!watch) return undefined;
    const { ownerId: _owner, ...rest } = watch;
    return { instanceId, ...copied(rest) } as InstanceWatchRecord;
  }

  private watchFor(instance: { id: string; ownerId: string }, change: Partial<StoredWatch>): void {
    const existing = this.watches.get(instance.id);
    this.watches.set(instance.id, { ...existing, ...asStored(copied(change)), ownerId: instance.ownerId });
  }

  async saveReach(instance: { id: string; ownerId: string }, reach: Reach): Promise<void> {
    this.watchFor(instance, { reach });
  }

  async savePresence(instance: { id: string; ownerId: string }, presence: boolean): Promise<void> {
    this.watchFor(instance, { presence });
  }

  async saveNotifyWhenUnreachable(instance: { id: string; ownerId: string }, on: boolean): Promise<void> {
    this.watchFor(instance, { notifyWhenUnreachable: on });
  }

  async deleteWatch(instanceId: string): Promise<void> {
    this.watches.delete(instanceId);
  }

  async getReleases(): Promise<InstanceRelease[]> {
    return [...this.releases].map(([imageTag, stored]) => ({ imageTag, ...copied(stored) }) as InstanceRelease);
  }

  async withdrawalTold(key: string): Promise<boolean> {
    return this.withdrawalNotices.has(key);
  }

  async recordWithdrawalTold(key: string, ownerId: string, at: string): Promise<void> {
    if (!this.withdrawalNotices.has(key)) this.withdrawalNotices.set(key, { ownerId, at });
  }

  async withdrawRelease(imageTag: string, withdrawal: Withdrawal | undefined): Promise<void> {
    const stored = this.releases.get(imageTag);
    if (!stored) return;
    if (withdrawal) stored.withdrawn = asStored(copied(withdrawal));
    else delete stored.withdrawn;
  }

  async recordRelease(release: InstanceRelease): Promise<InstanceRelease> {
    const { imageTag, servedAt, ...rest } = release;
    const stored: Fields = this.releases.get(imageTag) ?? { servedAt };
    const fields: Fields = { ...Object.fromEntries(RELEASE_FIELDS.map((field) => [field, undefined])), ...rest };
    for (const [field, value] of Object.entries(fields)) {
      if (value === undefined) delete stored[field];
      else stored[field] = asStored(copied(value));
    }
    this.releases.set(imageTag, stored);
    return { imageTag, ...copied(stored) } as InstanceRelease;
  }

  async saveSignInKey(instanceId: string, key: SignInKey): Promise<boolean> {
    const instance = this.instances.get(instanceId);
    if (!instance) return false;
    instance.signIn = asStored(copied(key));
    this.written(instanceId);
    return true;
  }

  async oidcUpsert(model: string, id: string, payload: Record<string, unknown>, _expiresIn?: number): Promise<void> {
    this.artifacts.set(`${model}:${id}`, {
      model,
      payload: JSON.stringify(payload),
      ...(typeof payload.grantId === 'string' ? { grantId: payload.grantId } : {}),
      ...(typeof payload.uid === 'string' ? { uid: payload.uid } : {}),
      ...(typeof payload.userCode === 'string' ? { userCode: payload.userCode } : {}),
      ...(typeof payload.accountId === 'string' ? { accountId: payload.accountId } : {}),
    });
  }

  async oidcFind(model: string, id: string): Promise<Record<string, unknown> | undefined> {
    const found = this.artifacts.get(`${model}:${id}`);
    return found ? JSON.parse(found.payload) as Record<string, unknown> : undefined;
  }

  async oidcFindBy(model: string, field: 'uid' | 'userCode', value: string): Promise<Record<string, unknown> | undefined> {
    const found = [...this.artifacts.values()].find((artifact) => artifact.model === model && artifact[field] === value);
    return found ? JSON.parse(found.payload) as Record<string, unknown> : undefined;
  }

  async oidcExtend(model: string, id: string, seconds: number): Promise<boolean> {
    const found = this.artifacts.get(`${model}:${id}`);
    const extended = extendedPayload(found && JSON.parse(found.payload) as Record<string, unknown>, seconds, Date.now());
    if (!found || !extended) return false;
    found.payload = JSON.stringify(extended);
    return true;
  }

  async oidcConsume(model: string, id: string): Promise<void> {
    const found = this.artifacts.get(`${model}:${id}`);
    if (!found) return;
    found.payload = JSON.stringify({ ...JSON.parse(found.payload) as Record<string, unknown>, consumed: Math.floor(Date.now() / 1000) });
  }

  async oidcDestroy(model: string, id: string): Promise<void> {
    this.artifacts.delete(`${model}:${id}`);
  }

  async oidcTake(model: string, id: string): Promise<Record<string, unknown> | undefined> {
    const key = `${model}:${id}`;
    const found = this.artifacts.get(key);
    if (!found) return undefined;
    this.artifacts.delete(key);
    return JSON.parse(found.payload) as Record<string, unknown>;
  }

  async oidcRevokeGrant(grantId: string): Promise<void> {
    for (const [key, artifact] of [...this.artifacts]) if (artifact.grantId === grantId) this.artifacts.delete(key);
    this.artifacts.delete(`Grant:${grantId}`);
  }

  async oidcGrantsOf(accountId: string): Promise<Record<string, unknown>[]> {
    return [...this.artifacts.values()].filter((artifact) => artifact.model === 'Grant' && artifact.accountId === accountId).map((artifact) => JSON.parse(artifact.payload) as Record<string, unknown>);
  }

  async oidcBindRegistration(code: string, client: RegisteringClient & { ownerId: string }): Promise<void> {
    const key = `InitialAccessToken:${code}`;
    const field = REGISTERING_FIELD[client.kind];
    for (const [other, artifact] of [...this.artifacts]) if (other !== key && artifact.model === 'InitialAccessToken' && artifact[field] === client.id) this.artifacts.delete(other);
    const found = this.artifacts.get(key);
    if (found) this.artifacts.set(key, { ...found, [field]: client.id, accountId: client.ownerId });
  }

  async oidcTakeRegistration(code: string): Promise<RegisteringClient | undefined> {
    const key = `InitialAccessToken:${code}`;
    const found = this.artifacts.get(key);
    const taken = registeringOf(found ? { ...found } : undefined);
    if (taken) this.artifacts.delete(key);
    return taken;
  }

  async oidcForgetAccount(accountId: string, keepRootSid?: string): Promise<string[]> {
    const sessions = [...this.artifacts].filter(([, artifact]) => artifact.model === 'Session' && artifact.accountId === accountId);
    const keep = keptRootSession(sessions.map(([key, artifact]) => ({ id: key, payload: JSON.parse(artifact.payload) as Record<string, unknown> })), keepRootSid);
    const grants = [...this.artifacts].filter(([key, artifact]) => artifact.model === 'Grant' && artifact.accountId === accountId && key !== keep?.grant);
    const grantIds = grants.map(([key]) => key.slice('Grant:'.length));
    const clientIds = grants.map(([, artifact]) => (JSON.parse(artifact.payload) as Record<string, unknown>).clientId).filter((id): id is string => typeof id === 'string');
    for (const [key, artifact] of [...this.artifacts]) {
      if (key === keep?.session || key === keep?.grant) continue;
      if ((artifact.accountId === accountId && (!keep || artifact.grantId !== keep.grantId)) || (artifact.grantId !== undefined && grantIds.includes(artifact.grantId))) this.artifacts.delete(key);
    }
    return [...new Set(clientIds)];
  }

  async enqueueLogout(delivery: LogoutDelivery): Promise<void> {
    const { id, ...rest } = delivery;
    this.logouts.set(id, { id, ...asStored(copied(rest)) });
  }

  async pendingLogouts(): Promise<LogoutDelivery[]> {
    return [...this.logouts.values()].map(copied).sort((a, b) => (a.revokedAt < b.revokedAt ? -1 : a.revokedAt > b.revokedAt ? 1 : 0));
  }

  async logoutDelivered(id: string): Promise<void> {
    this.logouts.delete(id);
  }

  async logoutFailed(id: string, error: string, at: string): Promise<void> {
    const delivery = this.logouts.get(id);
    if (!delivery) return;
    const attempts = delivery.attempts as number | null | undefined;
    if (attempts === null) throw new Error('Cannot apply $inc to a value of non-numeric type null');
    this.logouts.set(id, { ...delivery, lastError: error, lastTriedAt: at, attempts: (attempts ?? 0) + 1 });
  }

  async takeLogoutToken(jti: string, _until: Date): Promise<boolean> {
    if (this.logoutsTaken.has(jti)) return false;
    this.logoutsTaken.add(jti);
    return true;
  }

  async getDependencyFindings(): Promise<DependencyFinding[]> {
    return [...this.findings].map(([key, rest]) => ({ key, ...copied(rest) }));
  }

  async saveDependencyFindings(findings: readonly DependencyFinding[]): Promise<void> {
    const keys = new Set(findings.map((finding) => finding.key));
    for (const key of [...this.findings.keys()]) if (!keys.has(key)) this.findings.delete(key);
    for (const { key, ...rest } of findings) this.findings.set(key, asStored(copied(rest)));
  }

  async getDependencyCheck(): Promise<DependencyCheck | undefined> {
    return this.check ? copied(this.check) : undefined;
  }

  async saveDependencyCheck(check: DependencyCheck): Promise<void> {
    this.check = asStored(copied({ ...check }));
  }

  async getAppClients(instanceId: string, deploymentId?: string): Promise<AppOAuthClient[]> {
    return [...this.appClients.values()]
      .filter((client) => client.instanceId === instanceId && (!deploymentId || client.deploymentId === deploymentId))
      .map(copied);
  }

  async getAppClient(clientId: string): Promise<AppOAuthClient | undefined> {
    const found = this.appClients.get(clientId);
    return found ? copied(found) : undefined;
  }

  async saveAppClient(client: AppOAuthClient): Promise<void> {
    this.appClients.set(client.clientId, asStored(copied(client)));
  }

  async updateAppSignInClient(clientId: string, update: AppSignInClientUpdate): Promise<boolean> {
    const found = this.appClients.get(clientId);
    if (!found) return false;
    const { projectId: _was, backchannelLogoutUri: _wasHeard, ...rest } = found;
    this.appClients.set(clientId, asStored(copied({
      ...rest,
      redirectUris: update.redirectUris,
      ...(update.projectId === undefined ? {} : { projectId: update.projectId }),
      ...(update.backchannelLogoutUri === undefined ? {} : { backchannelLogoutUri: update.backchannelLogoutUri }),
    })));
    return true;
  }

  async deleteAppClient(clientId: string): Promise<boolean> {
    return this.appClients.delete(clientId);
  }

  async getAppAccounts(): Promise<AppAccountRow[]> {
    return [...this.appAccounts.values()].sort((a, b) => a.id.localeCompare(b.id)).map(copied);
  }

  async saveAppAccount(row: AppAccountRow): Promise<boolean> {
    if ((this.appAccounts.get(row.id)?.version ?? 0) !== row.version) return false;
    this.appAccounts.set(row.id, asStored(copied({ ...row, version: row.version + 1 })));
    if (newlyAsked(row)) for (const watcher of this.appAccountWatchers) queueMicrotask(() => watcher(row.deploymentId));
    return true;
  }

  async deleteAppAccounts(deploymentId: string): Promise<number> {
    const theirs = [...this.appAccounts.values()].filter((row) => row.deploymentId === deploymentId);
    for (const row of theirs) this.appAccounts.delete(row.id);
    return theirs.length;
  }

  watchAppAccounts(on: (deploymentId: string) => void): Watching {
    this.appAccountWatchers.add(on);
    return { ready: Promise.resolve(), close: async () => { this.appAccountWatchers.delete(on); } };
  }

  async deleteDeploymentAppClients(instanceId: string, deploymentId: string): Promise<number> {
    let deleted = 0;
    for (const [id, client] of [...this.appClients.entries()]) {
      if (client.instanceId === instanceId && client.deploymentId === deploymentId) {
        this.appClients.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  async deleteOwnerApiClients(ownerId: string): Promise<number> {
    let deleted = 0;
    for (const [id, client] of [...this.appClients.entries()]) {
      if (client.ownerId === ownerId && client.kind === 'app-api') {
        this.appClients.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  async countOwnerApiClients(ownerId: string): Promise<number> {
    let count = 0;
    for (const client of this.appClients.values()) {
      if (client.ownerId === ownerId && client.kind === 'app-api') count += 1;
    }
    return count;
  }
}
