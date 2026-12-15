import type { AccessRequest, EgressGrantRecord, EgressRequest } from '@koala/harness-types';
import { ignore } from '@koala/engine-core/failures';
import { type AreaStore, fieldChanges, fromDoc, type Identified } from '../platform/lib/collection.js';
import type { BindingTypeRecord } from './lib/service-binding.js';
import type {
  ClusterMetadata, DeploymentMetadata, PartialInfo, PendingApprovalMetadata, SecretKey,
} from '../platform/index.js';
import type { Collection, Db, Document } from 'mongodb';
import type { StoredAppSpec } from './lib/app-spec.js';
import type { WorkFailure } from './lib/work-failures.js';
import { SERVER_ORDER_LOG_LINES, type ServerOrder } from './lib/server-orders.js';
import { mergeRecord } from '../platform/lib/merge-record.js';
import { v4 as uuidv4 } from 'uuid';
import { hasPlainSecret, sealDeployment, unsealDeployment } from './lib/deployment-secrets.js';
import { keepWrittenDocuments, watchingAll, watchWrites, type Watching } from '../platform/lib/change-streams.js';
import { FOLLOWED_DEPLOYMENT_STATUSES, workflowMatch, type FollowedRecord } from './lib/followed-work.js';
import type { ProvisioningPatch, ProvisioningRecord } from './lib/provisioning.js';

export interface DeploymentHealth { status?: DeploymentMetadata['status']; healthReason?: string | undefined; startup?: DeploymentMetadata['startup'] }

export type { ProvisioningPatch };

export type ProvisioningOpened = { opened: true } | { opened: false; running: ProvisioningRecord };

export interface InfrastructureStore extends AreaStore {
  getClusters(): Promise<ClusterMetadata[]>;
  watchClusters(on: (cluster: ClusterMetadata) => void): Watching;
  watchFollowed(on: (followed: FollowedRecord) => void): Watching;
  saveCluster(cluster: ClusterMetadata): Promise<void>;
  deleteCluster(id: string): Promise<void>;
  patchCluster(id: string, patch: Partial<ClusterMetadata>): Promise<void>;
  getDeployments(): Promise<DeploymentMetadata[]>;
  saveDeployment(deployment: DeploymentMetadata): Promise<void>;
  patchDeploymentHealth(id: string, health: DeploymentHealth): Promise<void>;
  markGoneFromCluster(id: string, at: string): Promise<void>;
  deleteDeploymentsOfCluster(clusterId: string): Promise<number>;
  deleteDeployment(id: string): Promise<void>;
  saveDeploymentInfo(deployment: PartialInfo<DeploymentMetadata>): Promise<DeploymentMetadata>;
  sealDeploymentSecrets(): Promise<number>;
  dropClusterProviders(): Promise<number>;
  pinVllmLatest(version: string): Promise<number>;
  keepOlderAppsPublic(): Promise<number>;
  getAppSpecs(): Promise<StoredAppSpec[]>;
  saveAppSpec(spec: StoredAppSpec): Promise<void>;
  deleteAppSpec(id: string): Promise<void>;
  getPendingApprovals(): Promise<PendingApprovalMetadata[]>;
  savePendingApproval(approval: PendingApprovalMetadata): Promise<void>;
  deletePendingApproval(id: string): Promise<void>;
  getWorkFailures(ownerId?: string): Promise<WorkFailure[]>;
  addWorkFailure(failure: WorkFailure): Promise<void>;
  clearWorkFailures(ownerId: string, ids: readonly string[] | 'all', at: string): Promise<number>;
  pruneWorkFailures(before: string): Promise<void>;
  getEgressGrants(ownerId?: string): Promise<EgressGrantRecord[]>;
  saveEgressGrant(grant: EgressGrantRecord): Promise<void>;
  getEgressRequests(ownerId: string, filter?: { conversationId?: string | undefined; treeId?: string | undefined }): Promise<EgressRequest[]>;
  getEgressRequest(ownerId: string, id: string): Promise<EgressRequest | undefined>;
  saveEgressRequest(request: EgressRequest): Promise<void>;
  getAccessRequests(ownerId: string, conversationId?: string): Promise<AccessRequest[]>;
  getAccessRequest(ownerId: string, id: string): Promise<AccessRequest | undefined>;
  saveAccessRequest(request: AccessRequest): Promise<void>;
  getBindingTypes(): Promise<BindingTypeRecord[]>;
  saveBindingType(record: BindingTypeRecord): Promise<void>;
  deleteBindingType(id: string): Promise<void>;
  getServerOrders(ownerId: string): Promise<ServerOrder[]>;
  getServerOrder(id: string): Promise<ServerOrder | undefined>;
  saveServerOrder(order: ServerOrder): Promise<void>;
  patchServerOrder(id: string, patch: Partial<Omit<ServerOrder, 'id' | 'ownerId'>>): Promise<ServerOrder | undefined>;
  appendServerOrderLog(id: string, lines: readonly string[]): Promise<void>;
  getProvisioning(clusterId?: string): Promise<ProvisioningRecord[]>;
  getProvisioningRun(id: string): Promise<ProvisioningRecord | undefined>;
  openProvisioning(record: ProvisioningRecord): Promise<ProvisioningOpened>;
  patchProvisioning(id: string, patch: ProvisioningPatch, whileRunning?: boolean): Promise<ProvisioningRecord | undefined>;
  watchProvisioning(on: (record: ProvisioningRecord) => void): Watching;
}

type Stored = { _id: string } & Document;

function fieldsOf<T extends Identified>(entity: T): Document {
  const { id: _id, ...fields } = entity;
  return fields;
}

export const RETIRED_CLUSTER_PROVIDERS = 'clusterProviders';

export class MongoInfrastructureStore implements InfrastructureStore {
  constructor(private readonly db: () => Db, private readonly dataKey: SecretKey) {}

  private get accessRequests(): Collection<Stored> {
    return this.db().collection<Stored>('accessRequests');
  }

  private get appSpecs(): Collection<Stored> {
    return this.db().collection<Stored>('appSpecs');
  }

  private get bindingTypes(): Collection<Stored> {
    return this.db().collection<Stored>('bindingTypes');
  }

  private get clusters(): Collection<Stored> {
    return this.db().collection<Stored>('clusters');
  }

  private get deployments(): Collection<Stored> {
    return this.db().collection<Stored>('deployments');
  }

  private get egressGrants(): Collection<Stored> {
    return this.db().collection<Stored>('egressGrants');
  }

  private get egressRequests(): Collection<Stored> {
    return this.db().collection<Stored>('egressRequests');
  }

  private get pendingApprovals(): Collection<Stored> {
    return this.db().collection<Stored>('pendingApprovals');
  }

  private get provisioning(): Collection<Stored> {
    return this.db().collection<Stored>('provisioning');
  }

  private get serverOrders(): Collection<Stored> {
    return this.db().collection<Stored>('serverOrders');
  }

  private get serverOrderLogs(): Collection<{ _id: string; log?: string[] }> {
    return this.db().collection<{ _id: string; log?: string[] }>('serverOrders');
  }

  private get workFailures(): Collection<Stored> {
    return this.db().collection<Stored>('workFailures');
  }

  async ensureIndexes(): Promise<void> {
    await keepWrittenDocuments(this.db(), ['clusters', 'deployments', 'provisioning']);
    await this.clusters.createIndex({ name: 1 }, { unique: true });
    await this.deployments.createIndex({ clusterId: 1 });
    await this.deployments.dropIndex('name_1').catch(ignore('the old name-only index is gone once it has been dropped, and an install made after it never had one'));
    await this.deployments.createIndex({ ownerId: 1, name: 1 }, { unique: true });
    await this.provisioning.createIndex({ 'target.clusterId': 1 }, { unique: true, partialFilterExpression: { state: 'running' }, name: 'one_running_per_cluster' });
  }

  async getClusters(): Promise<ClusterMetadata[]> {
    return (await this.clusters.find({}).toArray()).map(doc => fromDoc<ClusterMetadata>(doc));
  }

  watchClusters(on: (cluster: ClusterMetadata) => void): Watching {
    return watchWrites(() => this.clusters, {}, (doc) => on(fromDoc<ClusterMetadata>(doc)));
  }

  watchFollowed(on: (followed: FollowedRecord) => void): Watching {
    return watchingAll([
      watchWrites(() => this.deployments, workflowMatch(FOLLOWED_DEPLOYMENT_STATUSES), (doc) => on({ kind: 'deployment', record: unsealDeployment(fromDoc<DeploymentMetadata>(doc), this.dataKey) })),
    ]);
  }

  async saveCluster(cluster: ClusterMetadata): Promise<void> {
    await this.clusters.replaceOne({ _id: cluster.id }, fieldsOf(cluster), { upsert: true });
  }

  async deleteCluster(id: string): Promise<void> {
    await this.clusters.deleteOne({ _id: id });
  }

  async patchCluster(id: string, patch: Partial<ClusterMetadata>): Promise<void> {
    const { id: _id, ...fields } = patch;
    const changes = fieldChanges(fields);
    if (changes.$set || changes.$unset) await this.clusters.updateOne({ _id: id }, changes);
  }

  async getDeployments(): Promise<DeploymentMetadata[]> {
    return (await this.deployments.find({}).toArray()).map(doc => unsealDeployment(fromDoc<DeploymentMetadata>(doc), this.dataKey));
  }

  async saveDeployment(deployment: DeploymentMetadata): Promise<void> {
    await this.deployments.replaceOne({ _id: deployment.id }, fieldsOf(sealDeployment(deployment, this.dataKey)), { upsert: true });
  }

  async patchDeploymentHealth(id: string, health: DeploymentHealth): Promise<void> {
    const changes = fieldChanges({ ...health });
    if (changes.$set || changes.$unset) await this.deployments.updateOne({ _id: id }, changes);
  }

  async markGoneFromCluster(id: string, at: string): Promise<void> {
    await this.deployments.updateOne({ _id: id }, { $set: { goneFromCluster: at } });
  }

  async deleteDeploymentsOfCluster(clusterId: string): Promise<number> {
    return (await this.deployments.deleteMany({ clusterId })).deletedCount;
  }

  async dropClusterProviders(): Promise<number> {
    const [found] = await this.db().listCollections({ name: RETIRED_CLUSTER_PROVIDERS }, { nameOnly: true }).toArray();
    if (!found) return 0;
    const rows = await this.db().collection(RETIRED_CLUSTER_PROVIDERS).countDocuments();
    await this.db().dropCollection(RETIRED_CLUSTER_PROVIDERS);
    return rows;
  }

  async pinVllmLatest(version: string): Promise<number> {
    return (await this.deployments.updateMany({ appType: 'vllm', webTag: 'latest' }, { $set: { webTag: version } })).modifiedCount;
  }

  async keepOlderAppsPublic(): Promise<number> {
    return (await this.deployments.updateMany({ publicAccess: { $exists: false } }, { $set: { publicAccess: 'public' } })).modifiedCount;
  }

  async sealDeploymentSecrets(): Promise<number> {
    const plain = (await this.deployments.find({}).toArray()).filter((doc) => hasPlainSecret(doc));
    for (const doc of plain) await this.saveDeployment(fromDoc<DeploymentMetadata>(doc));
    return plain.length;
  }

  async deleteDeployment(id: string): Promise<void> {
    await this.deployments.deleteOne({ _id: id });
  }

  async saveDeploymentInfo(deployment: PartialInfo<DeploymentMetadata>): Promise<DeploymentMetadata> {
    const id = deployment.id || uuidv4();
    const previous = (await this.getDeployments()).find((x: DeploymentMetadata) => x.id === id);
    const merged = mergeRecord(previous, deployment as Partial<DeploymentMetadata>);
    const d: DeploymentMetadata = {
      ...merged,

      id: id,
      name: merged.name || '',
      clusterId: merged.clusterId || '',
      strategy: merged.strategy || 'helm',
      status: merged.status || 'deploying',
    };
    await this.saveDeployment(d);
    return d;
  }

  async getAppSpecs(): Promise<StoredAppSpec[]> {
    return (await this.appSpecs.find({}).toArray()).map((doc) => fromDoc<StoredAppSpec>(doc));
  }

  async saveAppSpec(spec: StoredAppSpec): Promise<void> {
    await this.appSpecs.replaceOne({ _id: spec.id }, fieldsOf(spec), { upsert: true });
  }

  async deleteAppSpec(id: string): Promise<void> {
    await this.appSpecs.deleteOne({ _id: id });
  }

  async getPendingApprovals(): Promise<PendingApprovalMetadata[]> {
    return (await this.pendingApprovals.find({}).toArray()).map(doc => fromDoc<PendingApprovalMetadata>(doc));
  }

  async savePendingApproval(approval: PendingApprovalMetadata): Promise<void> {
    await this.pendingApprovals.replaceOne({ _id: approval.id }, fieldsOf(approval), { upsert: true });
  }

  async deletePendingApproval(id: string): Promise<void> {
    await this.pendingApprovals.deleteOne({ _id: id });
  }

  async getWorkFailures(ownerId?: string): Promise<WorkFailure[]> {
    const docs = await this.workFailures.find(ownerId === undefined ? {} : { ownerId }).sort({ failedAt: -1 }).toArray();
    return docs.map((doc) => fromDoc<WorkFailure>(doc));
  }

  async addWorkFailure(failure: WorkFailure): Promise<void> {
    await this.workFailures.updateOne({ _id: failure.id }, { $setOnInsert: fieldsOf(failure) }, { upsert: true });
  }

  async clearWorkFailures(ownerId: string, ids: readonly string[] | 'all', at: string): Promise<number> {
    const result = await this.workFailures.updateMany(
      { ownerId, clearedAt: { $exists: false }, ...(ids === 'all' ? {} : { _id: { $in: [...ids] } }) },
      { $set: { clearedAt: at } },
    );
    return result.modifiedCount;
  }

  async pruneWorkFailures(before: string): Promise<void> {
    await this.workFailures.deleteMany({ failedAt: { $lt: before } });
  }

  async getEgressGrants(ownerId?: string): Promise<EgressGrantRecord[]> {
    const docs = await this.egressGrants.find(ownerId === undefined ? {} : { ownerId }).toArray();
    return docs.map((d) => fromDoc<EgressGrantRecord>(d));
  }

  async saveEgressGrant(grant: EgressGrantRecord): Promise<void> {
    await this.egressGrants.replaceOne({ _id: grant.id }, fieldsOf(grant), { upsert: true });
  }

  async getEgressRequests(ownerId: string, filter: { conversationId?: string | undefined; treeId?: string | undefined } = {}): Promise<EgressRequest[]> {
    const query: Record<string, unknown> = { ownerId };
    if (filter.conversationId !== undefined) query.conversationId = filter.conversationId;
    if (filter.treeId !== undefined) query.treeId = filter.treeId;
    const docs = await this.egressRequests.find(query).sort({ createdAt: 1 }).toArray();
    return docs.map((d) => fromDoc<EgressRequest>(d));
  }

  async getServerOrders(ownerId: string): Promise<ServerOrder[]> {
    const docs = await this.serverOrders.find({ ownerId }, { projection: { log: 0 } }).sort({ createdAt: -1 }).toArray();
    return docs.map((doc) => fromDoc<ServerOrder>(doc));
  }

  async getServerOrder(id: string): Promise<ServerOrder | undefined> {
    const doc = await this.serverOrders.findOne({ _id: id });
    return doc ? fromDoc<ServerOrder>(doc) : undefined;
  }

  async saveServerOrder(order: ServerOrder): Promise<void> {
    await this.serverOrders.replaceOne({ _id: order.id }, fieldsOf(order), { upsert: true });
  }

  async patchServerOrder(id: string, patch: Partial<Omit<ServerOrder, 'id' | 'ownerId'>>): Promise<ServerOrder | undefined> {
    const doc = await this.serverOrders.findOneAndUpdate({ _id: id }, fieldChanges({ ...patch, updatedAt: new Date().toISOString() }), { returnDocument: 'after' });
    return doc ? fromDoc<ServerOrder>(doc) : undefined;
  }

  async appendServerOrderLog(id: string, lines: readonly string[]): Promise<void> {
    if (lines.length === 0) return;
    await this.serverOrderLogs.updateOne({ _id: id }, { $push: { log: { $each: [...lines], $slice: -SERVER_ORDER_LOG_LINES } } });
  }

  async getProvisioning(clusterId?: string): Promise<ProvisioningRecord[]> {
    const docs = await this.provisioning.find(clusterId === undefined ? {} : { 'target.clusterId': clusterId }).sort({ startedAt: 1, _id: 1 }).toArray();
    return docs.map((doc) => fromDoc<ProvisioningRecord>(doc));
  }

  async getProvisioningRun(id: string): Promise<ProvisioningRecord | undefined> {
    const doc = await this.provisioning.findOne({ _id: id });
    return doc ? fromDoc<ProvisioningRecord>(doc) : undefined;
  }

  async openProvisioning(record: ProvisioningRecord): Promise<ProvisioningOpened> {
    try {
      await this.provisioning.insertOne({ _id: record.id, ...fieldsOf(record) });
      return { opened: true };
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    const running = await this.provisioning.findOne({ 'target.clusterId': record.target.clusterId, state: 'running' });
    return running ? { opened: false, running: fromDoc<ProvisioningRecord>(running) } : this.openProvisioning(record);
  }

  async patchProvisioning(id: string, patch: ProvisioningPatch, whileRunning = false): Promise<ProvisioningRecord | undefined> {
    const { pieces = [], ...fields } = patch;
    const changes = fieldChanges({ ...fields });
    const piecesSet = Object.fromEntries(pieces.map((piece, at) => [`pieces.$[p${at}]`, Object.fromEntries(Object.entries(piece).filter(([, value]) => value !== undefined))]));
    const update = pieces.length > 0 ? { ...changes, $set: { ...changes.$set, ...piecesSet } } : changes;
    const arrayFilters = pieces.map((piece, at) => ({ [`p${at}.key`]: piece.key }));
    const doc = await this.provisioning.findOneAndUpdate({ _id: id, ...(whileRunning ? { state: 'running' } : {}) }, update, { returnDocument: 'after', ...(arrayFilters.length > 0 ? { arrayFilters } : {}) });
    return doc ? fromDoc<ProvisioningRecord>(doc) : undefined;
  }

  watchProvisioning(on: (record: ProvisioningRecord) => void): Watching {
    return watchWrites(() => this.provisioning, {}, (doc) => on(fromDoc<ProvisioningRecord>(doc)));
  }

  async getEgressRequest(ownerId: string, id: string): Promise<EgressRequest | undefined> {
    const doc = await this.egressRequests.findOne({ _id: id, ownerId });
    return doc ? fromDoc<EgressRequest>(doc) : undefined;
  }

  async saveEgressRequest(request: EgressRequest): Promise<void> {
    await this.egressRequests.replaceOne({ _id: request.id }, fieldsOf(request), { upsert: true });
  }

  async getAccessRequests(ownerId: string, conversationId?: string): Promise<AccessRequest[]> {
    const query = conversationId === undefined ? { ownerId } : { ownerId, conversationId };
    const docs = await this.accessRequests.find(query).sort({ createdAt: 1 }).toArray();
    return docs.map((d) => fromDoc<AccessRequest>(d));
  }

  async getAccessRequest(ownerId: string, id: string): Promise<AccessRequest | undefined> {
    const doc = await this.accessRequests.findOne({ _id: id, ownerId });
    return doc ? fromDoc<AccessRequest>(doc) : undefined;
  }

  async saveAccessRequest(request: AccessRequest): Promise<void> {
    await this.accessRequests.replaceOne({ _id: request.id }, fieldsOf(request), { upsert: true });
  }

  async getBindingTypes(): Promise<BindingTypeRecord[]> {
    return (await this.bindingTypes.find({}).toArray()).map((doc) => fromDoc<BindingTypeRecord>(doc));
  }

  async saveBindingType(record: BindingTypeRecord): Promise<void> {
    await this.bindingTypes.replaceOne({ _id: record.id }, fieldsOf(record), { upsert: true });
  }

  async deleteBindingType(id: string): Promise<void> {
    await this.bindingTypes.deleteOne({ _id: id });
  }
}
