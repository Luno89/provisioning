import { sessionOf, type Tx } from '../platform/lib/transaction.js';
import type { ActionProposal, ActionStatus, McpRequest, McpRequestStatus } from '@koala/harness-types';
import { type AreaStore, type Identified, fieldChanges, fromDoc } from '../platform/lib/collection.js';
import { keepWrittenDocuments, watchNudges, watchWrites, type Watching } from '../platform/lib/change-streams.js';
import type { AuthoredExtension } from './lib/authored-extensions.js';
import type { DefinitionHead, DefinitionKind, DefinitionVersion, KeptContents, NewDefinitionVersion } from './lib/definition-versions.js';
import type { AutoModeSettings } from './lib/auto-mode.js';
import type { Collection, Db } from 'mongodb';
import { type Conversation, type ConversationAdditions, type ConversationMessage, type ConversationPicks, type MessageChange, NoNoteToAskError, openTurn, repliedWith, type TurnClosing, type TurnOpening } from './lib/conversations.js';
import type { PersonaRecord as EnginePersona, ToolDefinition as EngineTool, GrantKind, ToolGrant, WorkspaceDependency } from '@koala/agent-engine';
import type { ExtensionSettings } from './lib/extension-settings.js';
import { MARK_MESSAGE_CHARS, type RunMark, TURN_LOG_RETENTION_SECONDS, type TurnLogEntry, type TurnPlace } from './lib/turn-log.js';
import type { McpServerRecord } from './lib/mcp-servers.js';
import { type McpToolHint, hintKey } from './lib/mcp-tool-hints.js';
import { type ProcedureSource, procedureKey } from './lib/procedure-source.js';
import type { PublishedWorkspace } from './lib/published-workspace.js';
import type { RunEffort } from '@koala/agent-engine/procedure';
import { type RoomMark, type RoomRead, roomReadId } from './lib/room-reads.js';
import { type StoredNodeTrace, runTraceKey } from './lib/run-traces.js';
import type { CopyOfRun } from './lib/run-copy.js';
import type { Handover, HeldRunToken, RunEnded, RunGrant } from './lib/run-grants.js';
import { PRINTS_KEPT, READS_KEPT_DAYS, type PoisoningSignal, type ReadsPart, type RunReads, type SignalState } from './lib/poisoning.js';
import type { WorkspaceImageSpec } from './lib/workspace-image-seeds.js';

export interface EngineStore extends AreaStore {
  findRunEffort(runId: string): Promise<RunEffort | undefined>;
  reownRuns(from: string, to: string, runIds?: readonly string[] | undefined): Promise<number>;
  getWorkspaceImages(ownerId?: string): Promise<WorkspaceImageSpec[]>;
  saveWorkspaceImage(image: WorkspaceImageSpec): Promise<void>;
  getConversations(): Promise<Conversation[]>;
  getConversation(ownerId: string, id: string): Promise<Conversation | undefined>;
  allowToolInConversation(ownerId: string, conversationId: string, tool: string): Promise<boolean>;
  setConversationAutoMode(ownerId: string, conversationId: string, on: boolean): Promise<boolean>;
  bindConversation(ownerId: string, conversationId: string, binding: { treeId: string; projectId?: string | undefined }, tx?: Tx): Promise<boolean>;
  appendNotice(ownerId: string, conversationId: string, message: ConversationMessage): Promise<boolean>;
  appendMessage(ownerId: string, conversationId: string, message: ConversationMessage): Promise<boolean>;
  changeMessage(ownerId: string, conversationId: string, messageId: string, change: MessageChange): Promise<boolean>;
  whoseRun(runId: string): Promise<{ ownerId: string; askerId: string } | undefined>;
  turnPlace(turnId: string): Promise<TurnPlace | undefined>;
  markTurnAboutBuilds(turnId: string): Promise<void>;
  turnAboutBuilds(turnId: string): Promise<boolean>;
  runOrigin(ownerId: string, runId: string): Promise<{ agentId?: string | undefined; turnId: string } | undefined>;
  saveConversation(conversation: Conversation): Promise<boolean>;
  openTurn(turn: TurnOpening): Promise<Conversation>;
  closeTurn(turn: TurnClosing): Promise<Conversation | undefined>;
  changeConversation(ownerId: string, id: string, picks: ConversationPicks & { updatedAt: string }): Promise<Conversation | undefined>;
  addToConversation(ownerId: string, id: string, added: ConversationAdditions, at: string): Promise<Conversation | undefined>;
  deleteConversation(id: string): Promise<void>;
  markRoomRead(mark: RoomMark): Promise<RoomRead | undefined>;
  getRoomReads(personId: string): Promise<RoomRead[]>;
  dropUnkeptAttachments(): Promise<number>;
  getMcpRequests(ownerId: string, conversationId?: string): Promise<McpRequest[]>;
  getMcpRequest(ownerId: string, id: string): Promise<McpRequest | undefined>;
  saveMcpRequest(request: McpRequest): Promise<void>;
  moveMcpRequest(from: readonly McpRequestStatus[], next: McpRequest): Promise<boolean>;
  getMcpToolHints(ownerId: string): Promise<McpToolHint[]>;
  deleteMcpToolHint(ownerId: string, server: string, tool: string): Promise<void>;
  getActionProposals(ownerId: string, filter?: { conversationId?: string | undefined; treeId?: string | undefined }): Promise<ActionProposal[]>;
  getActionProposal(ownerId: string, id: string): Promise<ActionProposal | undefined>;
  saveActionProposal(proposal: ActionProposal): Promise<void>;
  getActionProposalsInStatus(status: ActionStatus): Promise<ActionProposal[]>;
  moveActionProposal(from: readonly ActionStatus[], next: ActionProposal): Promise<boolean>;
  getExtensionSettings(ownerId: string): Promise<ExtensionSettings | undefined>;
  addDefinitionVersion(version: NewDefinitionVersion, replaces: number, tx?: Tx): Promise<DefinitionVersion>;
  getDefinitionVersions(ownerId: string, kind: DefinitionKind, id: string, tx?: Tx): Promise<DefinitionVersion[]>;
  getDefinitionHeads(ownerId: string, kind: DefinitionKind, tx?: Tx): Promise<DefinitionHead[]>;
  keepDefinitionContents(contents: KeptContents, tx?: Tx): Promise<void>;
  getDefinitionContents(ownerId: string, name: string): Promise<KeptContents | undefined>;
  keepAllDefinitionContents(contents: readonly KeptContents[]): Promise<void>;
  getDefinitionContentsNamed(ownerId: string, names: readonly string[]): Promise<KeptContents[]>;
  watchDefinitionVersions(on: (version: DefinitionVersion) => void): Watching;
  getAuthoredExtensions(ownerId: string, tx?: Tx): Promise<AuthoredExtension[]>;
  saveAuthoredExtension(extension: AuthoredExtension, tx?: Tx): Promise<void>;
  deleteAuthoredExtension(ownerId: string, id: string): Promise<void>;
  saveExtensionSettings(settings: ExtensionSettings): Promise<void>;
  getAutoModeSettings(ownerId: string): Promise<AutoModeSettings | undefined>;
  saveAutoModeSettings(settings: AutoModeSettings): Promise<void>;
  getProcedure(ownerId: string, id: string, tx?: Tx): Promise<ProcedureSource | undefined>;
  getProcedures(ownerId?: string, tx?: Tx): Promise<ProcedureSource[]>;
  saveProcedure(source: ProcedureSource, tx?: Tx): Promise<void>;
  deleteProcedure(ownerId: string | undefined, id: string, tx?: Tx): Promise<void>;
  saveCopyOfRun(copy: CopyOfRun): Promise<void>;
  getCopyOfRun(ownerId: string, runId: string): Promise<CopyOfRun | undefined>;
  saveRunTraces(traces: StoredNodeTrace[]): Promise<void>;
  getRunTraces(ownerId: string, runId: string): Promise<StoredNodeTrace[]>;
  appendTurnLog(entry: TurnLogEntry): Promise<void>;
  getTurnLog(ownerId: string, turnId: string, after: number): Promise<TurnLogEntry[]>;
  getTurnLogMarks(ownerId: string, turnId: string, types: readonly string[]): Promise<RunMark[]>;
  lastTurnLogSeq(turnId: string): Promise<number>;
  recentTurns(ownerId: string, since: string, limit: number): Promise<TurnLogEntry[]>;
  saveRunEffort(effort: RunEffort): Promise<void>;
  getRunEffort(ownerId: string, procedureId: string, modelKey?: string): Promise<RunEffort[]>;
  getEnginePersonas(ownerId?: string, tx?: Tx): Promise<EnginePersona[]>;
  saveEnginePersona(persona: EnginePersona, tx?: Tx): Promise<void>;
  deleteEnginePersona(ownerId: string | undefined, slug: string, tx?: Tx): Promise<void>;
  getPublishedWorkspace(ownerId: string, treeId: string): Promise<PublishedWorkspace | undefined>;
  getPublishedWorkspaces(ownerId: string): Promise<PublishedWorkspace[]>;
  savePublishedWorkspace(workspace: PublishedWorkspace): Promise<void>;
  deletePublishedWorkspace(ownerId: string, treeId: string): Promise<void>;
  getMcpServers(ownerId: string): Promise<McpServerRecord[]>;
  saveMcpServer(server: McpServerRecord): Promise<void>;
  deleteMcpServer(ownerId: string, id: string): Promise<void>;
  getWorkspaceDependencies(ownerId: string): Promise<WorkspaceDependency[]>;
  saveWorkspaceDependency(dependency: WorkspaceDependency & { ownerId: string }): Promise<void>;
  deleteWorkspaceDependency(ownerId: string, name: string): Promise<void>;
  getToolGrants(ownerId: string, tx?: Tx): Promise<ToolGrant[]>;
  saveToolGrant(grant: ToolGrant & { ownerId: string }, tx?: Tx): Promise<void>;
  deleteToolGrant(ownerId: string, agent: string, tool: string, kind?: GrantKind | undefined, tx?: Tx): Promise<void>;
  deleteToolGrantsFor(ownerId: string | undefined, of: { agent?: string; tool?: string; kind?: GrantKind | undefined }, tx?: Tx): Promise<number>;
  getEngineTools(ownerId?: string): Promise<EngineTool[]>;
  saveEngineTool(tool: EngineTool): Promise<void>;
  deleteEngineTool(ownerId: string | undefined, name: string): Promise<void>;
  saveRunGrant(grant: RunGrant): Promise<void>;
  getRunGrant(id: string): Promise<RunGrant | undefined>;
  deleteRunGrant(id: string): Promise<void>;
  getRunGrantOfRun(runId: string): Promise<RunGrant | undefined>;
  getLiveRunGrants(personId: string): Promise<RunGrant[]>;
  swapRunGrantToken(grantId: string, token: HeldRunToken, fromTurn: number): Promise<boolean>;
  getRunGrantTokens(grantId: string): Promise<HeldRunToken[]>;
  dropRunGrantToken(grantId: string, key: string): Promise<void>;
  getRunGrantsHoldingTokens(): Promise<string[]>;
  saveRunEnded(ending: RunEnding): Promise<void>;
  saveRunHandover(ownerId: string, runId: string, handover: Handover): Promise<void>;
  getRunEndings(ownerId: string, runIds: readonly string[]): Promise<RunEnding[]>;
  openRunReads(key: string, ownerId: string, runId: string, fpKey: string, at: string): Promise<RunReads>;
  addRunReads(key: string, part: ReadsPart, at: string): Promise<void>;
  getRunReadsOfRuns(runIds: readonly string[]): Promise<RunReads[]>;
  dateRunReads(): Promise<number>;
  savePoisoningSignal(signal: PoisoningSignal): Promise<boolean>;
  getPoisoningSignals(ownerId: string, filter?: { state?: SignalState | undefined; runIds?: readonly string[] | undefined }): Promise<PoisoningSignal[]>;
  getPoisoningSignal(ownerId: string, id: string): Promise<PoisoningSignal | undefined>;
  setPoisoningSignalState(ownerId: string, id: string, state: SignalState, because?: string | undefined): Promise<boolean>;
  getUntoldPoisoningSignals(): Promise<PoisoningSignal[]>;
  watchPoisoningSignals(on: () => void): Watching;
  markPoisoningSignalTold(id: string, at: string): Promise<void>;
}

export interface RunEnding {
  runId: string;
  ownerId: string;
  agentSlug?: string | undefined;
  depth?: number | undefined;
  ended?: RunEnded | undefined;
  handover?: Handover | undefined;
}

type Keyed = { _id: string };

const keyedDoc = <T extends Identified>(entity: T): { _id: string; rest: Omit<T, 'id'> } => {
  const { id, ...rest } = entity;
  return { _id: id, rest };
};

const readsOf = ({ _id, lastReadAt, ...rest }: Record<string, unknown>): RunReads =>
  ({ key: String(_id), ...rest, lastReadAt: (lastReadAt as Date).toISOString() }) as RunReads;

const toolGrantKey = (ownerId: string, agent: string, tool: string, kind?: GrantKind | undefined): string => (kind === 'server' || kind === 'agent' ? `${ownerId}:${agent}:${kind}:${tool}` : `${ownerId}:${agent}:${tool}`);
const kindFilter = (kind: GrantKind | undefined): Record<string, unknown> => (kind === 'tool' ? { kind: { $nin: ['server', 'agent'] } } : kind ? { kind } : {});

export class MongoEngineStore implements EngineStore {
  constructor(private readonly db: () => Db) {}

  private get actionProposals(): Collection<Keyed> {
    return this.db().collection<Keyed>('actionProposals');
  }



  private get authoredExtensions(): Collection<Keyed> {
    return this.db().collection<Keyed>('authoredExtensions');
  }

  private get autoModeSettings(): Collection<Keyed> {
    return this.db().collection<Keyed>('autoModeSettings');
  }

  private get conversations(): Collection<Keyed> {
    return this.db().collection<Keyed>('conversations');
  }

  private get enginePersonas(): Collection<Keyed> {
    return this.db().collection<Keyed>('enginePersonas');
  }

  private get definitionContents(): Collection<Keyed> {
    return this.db().collection<Keyed>('definitionContents');
  }

  private get definitionHeads(): Collection<Keyed> {
    return this.db().collection<Keyed>('definitionHeads');
  }

  private get definitionVersions(): Collection<Keyed> {
    return this.db().collection<Keyed>('definitionVersions');
  }

  private get engineTools(): Collection<Keyed> {
    return this.db().collection<Keyed>('engineTools');
  }

  private get extensionSettings(): Collection<Keyed> {
    return this.db().collection<Keyed>('extensionSettings');
  }

  private get mcpRequests(): Collection<Keyed> {
    return this.db().collection<Keyed>('mcpRequests');
  }

  private get mcpServers(): Collection<Keyed> {
    return this.db().collection<Keyed>('mcpServers');
  }

  private get mcpToolHints(): Collection<Keyed> {
    return this.db().collection<Keyed>('mcpToolHints');
  }

  private get procedures(): Collection<Keyed> {
    return this.db().collection<Keyed>('procedures');
  }

  private get publishedWorkspaces(): Collection<Keyed> {
    return this.db().collection<Keyed>('publishedWorkspaces');
  }

  private get roomReads(): Collection<Keyed> {
    return this.db().collection<Keyed>('roomReads');
  }

  private get runEffort(): Collection<Keyed> {
    return this.db().collection<Keyed>('engineRunEffort');
  }

  private get runCopies(): Collection<Keyed> {
    return this.db().collection<Keyed>('engineRunCopies');
  }

  private get runGrants(): Collection<Keyed> {
    return this.db().collection<Keyed>('runGrants');
  }

  private get runEndings(): Collection<Keyed> {
    return this.db().collection<Keyed>('runEndings');
  }

  private get runReads(): Collection<Keyed> {
    return this.db().collection<Keyed>('runReads');
  }

  private get poisoningSignals(): Collection<Keyed> {
    return this.db().collection<Keyed>('poisoningSignals');
  }

  private get runTraces(): Collection<Keyed> {
    return this.db().collection<Keyed>('engineRunTraces');
  }

  private get toolGrants(): Collection<Keyed> {
    return this.db().collection<Keyed>('toolGrants');
  }

  private get turnLogs(): Collection {
    return this.db().collection('turnLogs');
  }

  private get workspaceDependencies(): Collection<Keyed> {
    return this.db().collection<Keyed>('workspaceDependencies');
  }

  private get workspaceImages(): Collection<Keyed> {
    return this.db().collection<Keyed>('workspaceImages');
  }

  async ensureIndexes(): Promise<void> {
    await this.roomReads.createIndex({ ownerId: 1 });
    await this.roomReads.createIndex({ conversationId: 1 });
    await this.runReads.createIndex({ runs: 1 });
    await this.runReads.createIndex({ lastReadAt: 1 }, { expireAfterSeconds: READS_KEPT_DAYS * 24 * 60 * 60 });
    await this.poisoningSignals.createIndex({ ownerId: 1, state: 1, at: -1 });
    await this.poisoningSignals.createIndex({ toldAt: 1, severity: 1 });
    await this.runTraces.createIndex({ ownerId: 1, runId: 1, sequence: 1 });
    await this.turnLogs.createIndex({ turnId: 1, seq: 1 }, { unique: true });
    await this.turnLogs.createIndex({ at: 1 }, { expireAfterSeconds: TURN_LOG_RETENTION_SECONDS });
    await this.turnLogs.createIndex({ ownerId: 1, seq: 1, at: -1 });
    await this.turnLogs.createIndex({ 'events.runId': 1 });
    await this.toolGrants.createIndex({ ownerId: 1, agent: 1 });
    await this.runEffort.createIndex({ ownerId: 1, procedureId: 1, modelKey: 1, finishedAt: -1 });
    await this.runGrants.createIndex({ personId: 1, state: 1 });
    await this.runGrants.createIndex({ runId: 1 });
    await this.runEndings.createIndex({ ownerId: 1, runId: 1 });
    await keepWrittenDocuments(this.db(), ['definitionVersions']);
    await this.definitionVersions.createIndex({ ownerId: 1, kind: 1, id: 1, number: -1 });
    await this.definitionHeads.createIndex({ ownerId: 1, kind: 1 });
    await this.definitionContents.createIndex({ ownerId: 1 });
  }

  async addDefinitionVersion(version: NewDefinitionVersion, replaces: number, tx?: Tx): Promise<DefinitionVersion> {
    const key = `${version.ownerId}:${version.kind}:${version.id}`;
    const head = await this.definitionHeads.findOneAndUpdate(
      { _id: key },
      [{ $set: {
        ownerId: { $literal: version.ownerId }, kind: { $literal: version.kind }, id: { $literal: version.id }, name: { $literal: version.name }, at: { $literal: version.at },
        last: { $add: [{ $max: ['$last', { $literal: replaces }] }, 1] },
      } }],
      { upsert: true, returnDocument: 'after', ...sessionOf(tx) },
    ) as unknown as { last: number };
    const added: DefinitionVersion = { ...version, number: head.last };
    await this.definitionVersions.insertOne({ _id: `${key}:${added.number}`, ...added } as never, sessionOf(tx));
    return added;
  }

  async getDefinitionVersions(ownerId: string, kind: DefinitionKind, id: string, tx?: Tx): Promise<DefinitionVersion[]> {
    const docs = await this.definitionVersions.find({ ownerId, kind, id }, sessionOf(tx)).sort({ number: -1 }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as DefinitionVersion);
  }

  async getDefinitionHeads(ownerId: string, kind: DefinitionKind, tx?: Tx): Promise<DefinitionHead[]> {
    const docs = await this.definitionHeads.find({ ownerId, kind }, sessionOf(tx)).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as DefinitionHead);
  }

  async keepDefinitionContents(contents: KeptContents, tx?: Tx): Promise<void> {
    await this.definitionContents.updateOne({ _id: `${contents.ownerId}:${contents.name}` }, { $setOnInsert: { ...contents } }, { upsert: true, ...sessionOf(tx) });
  }

  async getDefinitionContents(ownerId: string, name: string): Promise<KeptContents | undefined> {
    const doc = await this.definitionContents.findOne({ _id: `${ownerId}:${name}` });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return rest as unknown as KeptContents;
  }

  async keepAllDefinitionContents(contents: readonly KeptContents[]): Promise<void> {
    if (contents.length === 0) return;
    await this.definitionContents.bulkWrite(contents.map((one) => ({
      updateOne: { filter: { _id: `${one.ownerId}:${one.name}` }, update: { $setOnInsert: { ...one } }, upsert: true },
    })), { ordered: false });
  }

  async getDefinitionContentsNamed(ownerId: string, names: readonly string[]): Promise<KeptContents[]> {
    if (names.length === 0) return [];
    const docs = await this.definitionContents.find({ _id: { $in: names.map((name) => `${ownerId}:${name}`) } }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as KeptContents);
  }

  watchDefinitionVersions(on: (version: DefinitionVersion) => void): Watching {
    return watchWrites(() => this.definitionVersions, {}, ({ _id, ...rest }) => on(rest as unknown as DefinitionVersion));
  }

  async saveRunGrant(grant: RunGrant): Promise<void> {
    const { _id, rest } = keyedDoc(grant);
    await this.runGrants.updateOne({ _id }, [{ $replaceWith: { $mergeObjects: [{ _id: '$_id' }, { $literal: rest }, { tokens: '$tokens' }, { $cond: [{ $eq: ['$aboutBuilds', true] }, { aboutBuilds: true }, {}] }] } }], { upsert: true });
  }

  async markTurnAboutBuilds(turnId: string): Promise<void> {
    await this.runGrants.updateOne({ runId: turnId }, { $set: { aboutBuilds: true } });
  }

  async turnAboutBuilds(turnId: string): Promise<boolean> {
    return (await this.runGrants.countDocuments({ runId: turnId, aboutBuilds: true }, { limit: 1 })) > 0;
  }

  async getRunGrant(id: string): Promise<RunGrant | undefined> {
    const doc = await this.runGrants.findOne({ _id: id as never }, { projection: { tokens: 0 } });
    return doc ? fromDoc<RunGrant>(doc) : undefined;
  }

  async swapRunGrantToken(grantId: string, token: HeldRunToken, fromTurn: number): Promise<boolean> {
    const { key, ...held } = token;
    const at = `tokens.${key}`;
    const found = await this.runGrants.updateOne(
      { _id: grantId as never, state: 'live', ...(fromTurn === 0 ? { [at]: { $exists: false } } : { [`${at}.turn`]: fromTurn }) },
      { $set: { [at]: held } },
    );
    return found.matchedCount === 1;
  }

  async getRunGrantTokens(grantId: string): Promise<HeldRunToken[]> {
    const doc = await this.runGrants.findOne({ _id: grantId as never }, { projection: { tokens: 1 } });
    const tokens = ((doc as { tokens?: unknown } | null)?.tokens ?? {}) as Record<string, Omit<HeldRunToken, 'key'>>;
    return Object.entries(tokens).map(([key, held]) => ({ key, turn: held.turn, access: held.access, refresh: held.refresh, expiresAt: held.expiresAt }));
  }

  async dropRunGrantToken(grantId: string, key: string): Promise<void> {
    await this.runGrants.updateOne({ _id: grantId as never }, { $unset: { [`tokens.${key}`]: '' } });
    await this.runGrants.updateOne({ _id: grantId as never, tokens: {} }, { $unset: { tokens: '' } });
  }

  async getRunGrantsHoldingTokens(): Promise<string[]> {
    return (await this.runGrants.find({ tokens: { $exists: true } }, { projection: { _id: 1 } }).toArray()).map((doc) => String(doc._id));
  }

  async deleteRunGrant(id: string): Promise<void> {
    await this.runGrants.deleteOne({ _id: id as never });
  }

  async getRunGrantOfRun(runId: string): Promise<RunGrant | undefined> {
    const doc = await this.runGrants.findOne({ runId }, { projection: { tokens: 0 } });
    return doc ? fromDoc<RunGrant>(doc) : undefined;
  }

  async getLiveRunGrants(personId: string): Promise<RunGrant[]> {
    return (await this.runGrants.find({ personId, state: 'live' }, { projection: { tokens: 0 } }).toArray()).map((doc) => fromDoc<RunGrant>(doc));
  }

  async openRunReads(key: string, ownerId: string, runId: string, fpKey: string, at: string): Promise<RunReads> {
    const doc = await this.runReads.findOneAndUpdate(
      { _id: key as never },
      { $setOnInsert: { ownerId, fpKey, classes: [], private: [], outside: [], hosts: [] }, $addToSet: { runs: runId }, $set: { lastReadAt: new Date(at) } },
      { upsert: true, returnDocument: 'after' },
    );
    return readsOf(doc as Record<string, unknown>);
  }

  async addRunReads(key: string, part: ReadsPart, at: string): Promise<void> {
    if (!part.classes.length && !part.private.length && !part.outside.length && !part.hosts.length && !part.readRuns?.length) return;
    await this.runReads.updateOne({ _id: key as never }, {
      $addToSet: { classes: { $each: part.classes }, hosts: { $each: part.hosts }, readRuns: { $each: part.readRuns ?? [] } },
      $push: { private: { $each: part.private, $slice: -PRINTS_KEPT }, outside: { $each: part.outside, $slice: -PRINTS_KEPT } },
      $set: { lastReadAt: new Date(at) },
    } as never);
  }

  async getRunReadsOfRuns(runIds: readonly string[]): Promise<RunReads[]> {
    if (!runIds.length) return [];
    return (await this.runReads.find({ runs: { $in: [...runIds] } }).toArray()).map((doc) => readsOf(doc as Record<string, unknown>));
  }

  async dateRunReads(): Promise<number> {
    const dated = await this.runReads.updateMany({ lastReadAt: { $type: 'string' } } as never, [{ $set: { lastReadAt: { $toDate: '$lastReadAt' } } }]);
    return dated.modifiedCount;
  }

  async savePoisoningSignal(signal: PoisoningSignal): Promise<boolean> {
    const { id, ...rest } = signal;
    const result = await this.poisoningSignals.updateOne({ _id: id as never }, { $setOnInsert: rest }, { upsert: true });
    return result.upsertedCount > 0;
  }

  async getPoisoningSignals(ownerId: string, filter: { state?: SignalState | undefined; runIds?: readonly string[] | undefined } = {}): Promise<PoisoningSignal[]> {
    const query: Record<string, unknown> = { ownerId };
    if (filter.state) query.state = filter.state;
    if (filter.runIds) query.runId = { $in: [...filter.runIds] };
    return (await this.poisoningSignals.find(query).sort({ at: -1 }).toArray()).map((doc) => fromDoc<PoisoningSignal>(doc));
  }

  async getPoisoningSignal(ownerId: string, id: string): Promise<PoisoningSignal | undefined> {
    const doc = await this.poisoningSignals.findOne({ _id: id as never, ownerId });
    return doc ? fromDoc<PoisoningSignal>(doc) : undefined;
  }

  async setPoisoningSignalState(ownerId: string, id: string, state: SignalState, because?: string | undefined): Promise<boolean> {
    const result = await this.poisoningSignals.updateOne({ _id: id as never, ownerId }, { $set: { state, ...(because ? { dismissedBecause: because } : {}) } });
    return result.matchedCount > 0;
  }

  async getUntoldPoisoningSignals(): Promise<PoisoningSignal[]> {
    return (await this.poisoningSignals.find({ toldAt: { $exists: false } }).sort({ at: 1 }).toArray()).map((doc) => fromDoc<PoisoningSignal>(doc));
  }

  async markPoisoningSignalTold(id: string, at: string): Promise<void> {
    await this.poisoningSignals.updateOne({ _id: id as never }, { $set: { toldAt: at } });
  }

  watchPoisoningSignals(on: () => void): Watching {
    return watchNudges(() => this.poisoningSignals, () => on());
  }

  async saveRunEnded(ending: RunEnding): Promise<void> {
    const { runId, ownerId, ...rest } = ending;
    await this.runEndings.updateOne({ _id: runId as never }, fieldChanges({ runId, ownerId, ...rest }), { upsert: true });
  }

  async saveRunHandover(ownerId: string, runId: string, handover: Handover): Promise<void> {
    await this.runEndings.updateOne({ _id: runId as never }, { $set: { runId, ownerId, handover } }, { upsert: true });
  }

  async getRunEndings(ownerId: string, runIds: readonly string[]): Promise<RunEnding[]> {
    if (runIds.length === 0) return [];
    return (await this.runEndings.find({ ownerId, runId: { $in: [...runIds] } }).toArray()).map((doc) => {
      const { _id, ...rest } = doc;
      return rest as unknown as RunEnding;
    });
  }

  async getConversations(): Promise<Conversation[]> {
    return (await this.conversations.find({}).toArray()).map((doc) => fromDoc<Conversation>(doc));
  }

  async getConversation(ownerId: string, id: string): Promise<Conversation | undefined> {
    const doc = await this.conversations.findOne({ _id: id, ownerId });
    return doc ? fromDoc<Conversation>(doc) : undefined;
  }

  async allowToolInConversation(ownerId: string, conversationId: string, tool: string): Promise<boolean> {
    const result = await this.conversations.updateOne({ _id: conversationId, ownerId }, { $addToSet: { allowedTools: tool } });
    return result.matchedCount > 0;
  }

  async setConversationAutoMode(ownerId: string, conversationId: string, on: boolean): Promise<boolean> {
    const result = await this.conversations.updateOne(
      { _id: conversationId, ownerId },
      on ? { $set: { autoMode: true } } : { $unset: { autoMode: '' } },
    );
    return result.matchedCount > 0;
  }

  async bindConversation(ownerId: string, conversationId: string, binding: { treeId: string; projectId?: string | undefined }, tx?: Tx): Promise<boolean> {
    const set = { treeId: binding.treeId, ...(binding.projectId ? { projectId: binding.projectId } : {}), updatedAt: new Date().toISOString() };
    const result = await this.conversations.updateOne({ _id: conversationId, ownerId, treeId: { $exists: false } }, { $set: set }, sessionOf(tx));
    return result.modifiedCount > 0;
  }

  async appendMessage(ownerId: string, conversationId: string, message: ConversationMessage): Promise<boolean> {
    const result = await this.conversations.updateOne({ _id: conversationId, ownerId }, { $push: { messages: message }, $set: { updatedAt: message.at } });
    return result.modifiedCount > 0;
  }

  async appendNotice(ownerId: string, conversationId: string, message: ConversationMessage): Promise<boolean> {
    if (!message.notice) return false;
    const result = await this.conversations.updateOne(
      { _id: conversationId, ownerId, 'messages.notice.key': { $ne: message.notice.key } },
      { $push: { messages: message }, $set: { updatedAt: message.at } },
    );
    return result.modifiedCount > 0;
  }

  async changeMessage(ownerId: string, conversationId: string, messageId: string, change: MessageChange): Promise<boolean> {
    const live = { 'message.id': messageId, 'message.deletedAt': { $exists: false } };
    const own = { ...live, 'message.role': 'user', 'message.author.kind': 'person', 'message.author.id': change.by };
    const at = (field: string): string => `messages.$[message].${field}`;
    const reaction = change.kind === 'react' || change.kind === 'unreact' ? { emoji: change.emoji, by: change.by } : undefined;
    const [which, update] = change.kind === 'react'
      ? [{ ...live, 'message.role': { $ne: 'notice' } }, { $addToSet: { [at('reactions')]: reaction } }]
      : change.kind === 'unreact'
        ? [live, { $pull: { [at('reactions')]: reaction } }]
        : change.kind === 'edit'
          ? [own, { $set: { [at('content')]: change.content, [at('editedAt')]: change.at } }]
          : [own, { $set: { [at('content')]: '', [at('deletedAt')]: change.at }, $unset: { [at('attachments')]: '', [at('reactions')]: '', [at('editedAt')]: '' } }];
    const result = await this.conversations.updateOne({ _id: conversationId, ownerId }, update as never, { arrayFilters: [which] });
    return result.modifiedCount > 0;
  }

  async turnPlace(turnId: string): Promise<TurnPlace | undefined> {
    const grant = await this.runGrants.findOne({ runId: turnId }, { projection: { ownerId: 1, scope: 1 } }) as { ownerId?: string; scope?: { conversationId?: string } } | null;
    if (!grant?.ownerId) return undefined;
    const conversationId = grant.scope?.conversationId;
    const conversation = conversationId ? await this.conversations.findOne({ _id: conversationId, ownerId: grant.ownerId }, { projection: { projectId: 1 } }) as { projectId?: string } | null : null;
    return { ownerId: grant.ownerId, ...(conversationId ? { conversationId } : {}), ...(conversation?.projectId ? { projectId: conversation.projectId } : {}) };
  }

  async whoseRun(runId: string): Promise<{ ownerId: string; askerId: string } | undefined> {
    const own = await this.askerOf({ runId });
    if (own) return own;
    const turn = await this.turnLogs.findOne({ 'events.runId': runId }, { projection: { ownerId: 1, turnId: 1 } }) as { ownerId?: string; turnId?: string } | null;
    return turn?.ownerId && turn.turnId ? this.askerOf({ runId: turn.turnId, ownerId: turn.ownerId }) : undefined;
  }

  private async askerOf(turn: { runId: string; ownerId?: string }): Promise<{ ownerId: string; askerId: string } | undefined> {
    const grant = await this.runGrants.findOne(turn, { projection: { ownerId: 1, personId: 1 } }) as { ownerId?: string; personId?: string } | null;
    return grant?.ownerId && grant.personId ? { ownerId: grant.ownerId, askerId: grant.personId } : undefined;
  }

  async runOrigin(ownerId: string, runId: string): Promise<{ agentId?: string | undefined; turnId: string } | undefined> {
    const found = await this.turnLogs.findOne(
      { ownerId, events: { $elemMatch: { runId, type: 'run.started' } } },
      { projection: { turnId: 1, events: { $elemMatch: { runId, type: 'run.started' } } } },
    ) as { turnId?: string; events?: { agentId?: string }[] } | null;
    if (!found?.turnId) return undefined;
    const agentId = found.events?.[0]?.agentId;
    return { turnId: found.turnId, ...(agentId ? { agentId } : {}) };
  }

  private async upsertOwnConversation<T>(ownerId: string, id: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      if (!(await this.getConversation(ownerId, id))) throw new Error('You have no conversation with that id.', { cause: err });
      return this.upsertOwnConversation(ownerId, id, write);
    }
  }

  async saveConversation(conversation: Conversation): Promise<boolean> {
    const { _id: id, rest } = keyedDoc(conversation);
    const { ownerId, ...held } = rest;
    const result = await this.upsertOwnConversation(ownerId, id, () => this.conversations.updateOne({ _id: id, ownerId }, { $setOnInsert: held }, { upsert: true }));
    return result.upsertedCount > 0;
  }

  async openTurn(turn: TurnOpening): Promise<Conversation> {
    if (turn.asks) return this.openTurnOnNote(turn, turn.asks);
    const { ownerId, conversationId, runId } = turn;
    const fresh = openTurn(undefined, turn);
    const opened = { $in: [runId, { $ifNull: ['$messages.runId', []] }] };
    const doc = await this.upsertOwnConversation(ownerId, conversationId, () => this.conversations.findOneAndUpdate({ _id: conversationId, ownerId }, [{
      $set: {
        title: { $ifNull: ['$title', { $literal: fresh.title }] },
        createdAt: { $ifNull: ['$createdAt', fresh.createdAt] },
        messages: { $cond: [opened, '$messages', { $concatArrays: [{ $ifNull: ['$messages', []] }, { $literal: fresh.messages }] }] },
        liveTurn: { $cond: [opened, '$liveTurn', { $literal: fresh.liveTurn }] },
        updatedAt: { $cond: [opened, '$updatedAt', fresh.updatedAt] },
      },
    }], { upsert: true, returnDocument: 'after' }));
    return fromDoc<Conversation>(doc);
  }

  private async openTurnOnNote(turn: TurnOpening, asks: string): Promise<Conversation> {
    const { ownerId, conversationId, runId, message, askedBy, now } = turn;
    const note = { role: 'user', runId: { $exists: false }, at: asks, content: message, ...(askedBy === undefined ? {} : { 'author.kind': 'person', 'author.id': askedBy }) };
    const doc = await this.conversations.findOneAndUpdate(
      { _id: conversationId, ownerId, $and: [{ 'messages.runId': { $ne: runId } }, { messages: { $elemMatch: note } }] },
      { $set: { 'messages.$[note].runId': runId, liveTurn: { runId, startedAt: now }, updatedAt: now } },
      { arrayFilters: [Object.fromEntries(Object.entries(note).map(([field, value]) => [`note.${field}`, value]))], returnDocument: 'after' },
    );
    if (doc) return fromDoc<Conversation>(doc);
    const held = await this.getConversation(ownerId, conversationId);
    if (held?.messages.some((one) => one.runId === runId)) return held;
    throw new NoNoteToAskError(asks);
  }

  async closeTurn(turn: TurnClosing): Promise<Conversation | undefined> {
    const { ownerId, conversationId, runId, now, compaction, session } = turn;
    const reply = { ...turn.reply, ...((await this.turnAboutBuilds(runId)) ? { aboutBuilds: true as const } : {}) };
    const answered = { $anyElementTrue: { $map: { input: '$messages', as: 'message', in: { $and: [{ $eq: ['$$message.role', 'assistant'] }, { $eq: ['$$message.runId', runId] }] } } } };
    const doc = await this.conversations.findOneAndUpdate({ _id: conversationId, ownerId }, [{
      $set: {
        messages: { $cond: [answered, '$messages', { $concatArrays: ['$messages', [{ $literal: repliedWith(runId, reply) }]] }] },
        updatedAt: { $cond: [answered, '$updatedAt', now] },
        liveTurn: { $cond: [{ $eq: ['$liveTurn.runId', runId] }, '$$REMOVE', '$liveTurn'] },
        ...(compaction ? { compaction: { $cond: [{ $gt: [compaction.through, { $ifNull: ['$compaction.through', 0] }] }, { $literal: compaction }, '$compaction'] } } : {}),
        ...(session ? { machineSessions: { $mergeObjects: ['$machineSessions', { $literal: { [session.key]: session.id } }] } } : {}),
      },
    }], { returnDocument: 'after' });
    return doc ? fromDoc<Conversation>(doc) : undefined;
  }

  async changeConversation(ownerId: string, id: string, picks: ConversationPicks & { updatedAt: string }): Promise<Conversation | undefined> {
    const doc = await this.conversations.findOneAndUpdate({ _id: id, ownerId }, fieldChanges(picks), { returnDocument: 'after' });
    return doc ? fromDoc<Conversation>(doc) : undefined;
  }

  async addToConversation(ownerId: string, id: string, added: ConversationAdditions, at: string): Promise<Conversation | undefined> {
    const each = Object.fromEntries(Object.entries(added).map(([field, values]) => [field, { $each: values }]));
    const doc = await this.conversations.findOneAndUpdate({ _id: id, ownerId }, { $addToSet: each, $set: { updatedAt: at } } as never, { returnDocument: 'after' });
    return doc ? fromDoc<Conversation>(doc) : undefined;
  }

  async deleteConversation(id: string): Promise<void> {
    await this.conversations.deleteOne({ _id: id });
    await this.roomReads.deleteMany({ conversationId: id });
  }

  async markRoomRead(mark: RoomMark): Promise<RoomRead | undefined> {
    const { personId, conversationId, through, at } = mark;
    const before = await this.roomReads.findOneAndUpdate(
      { _id: roomReadId(mark) },
      { $max: { through }, $set: { seenAt: at }, $setOnInsert: { ownerId: personId, conversationId, firstAt: at } },
      { upsert: true, returnDocument: 'before' },
    );
    return before ? fromDoc<RoomRead>(before) : undefined;
  }

  async getRoomReads(personId: string): Promise<RoomRead[]> {
    return (await this.roomReads.find({ ownerId: personId }).toArray()).map((doc) => fromDoc<RoomRead>(doc));
  }

  async dropUnkeptAttachments(): Promise<number> {
    const kept = { $and: [{ $eq: [{ $type: '$$file.fileId' }, 'string'] }, { $ne: ['$$file.fileId', ''] }] };
    const unkept = { $or: [{ fileId: { $not: { $type: 'string' } } }, { fileId: '' }] };
    const result = await this.conversations.updateMany({ messages: { $elemMatch: { attachments: { $elemMatch: unkept } } } }, [{
      $set: {
        messages: {
          $map: {
            input: '$messages',
            as: 'message',
            in: {
              $let: {
                vars: { attachments: { $filter: { input: { $ifNull: ['$$message.attachments', []] }, as: 'file', cond: kept } } },
                in: {
                  $cond: [
                    { $eq: [{ $type: '$$message.attachments' }, 'missing'] },
                    '$$message',
                    { $cond: [{ $gt: [{ $size: '$$attachments' }, 0] }, { $mergeObjects: ['$$message', { attachments: '$$attachments' }] }, { $unsetField: { field: 'attachments', input: '$$message' } }] },
                  ],
                },
              },
            },
          },
        },
      },
    }]);
    return result.modifiedCount;
  }

  async getWorkspaceImages(ownerId?: string): Promise<WorkspaceImageSpec[]> {
    const filter = ownerId ? { $or: [{ ownerId }, { ownerId: { $exists: false } }] } : {};
    const docs = await this.workspaceImages.find(filter).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as WorkspaceImageSpec);
  }

  async saveWorkspaceImage(image: WorkspaceImageSpec): Promise<void> {
    const { _id: _ignored, ...doc } = image as WorkspaceImageSpec & { _id?: unknown };
    await this.workspaceImages.replaceOne(
      { _id: `${image.ownerId}:${image.id}` } as never,
      doc,
      { upsert: true },
    );
  }

  async findRunEffort(runId: string): Promise<RunEffort | undefined> {
    const doc = await this.runEffort.findOne({ _id: runId as never });
    if (!doc) return undefined;
    const { _id, ...effort } = doc;
    return effort as unknown as RunEffort;
  }

  async reownRuns(from: string, to: string, runIds?: readonly string[] | undefined): Promise<number> {
    if (runIds && runIds.length === 0) return 0;
    const runs = runIds ? { runId: { $in: [...runIds] } } : {};
    const turns = runIds ? { turnId: { $in: [...runIds] } } : {};
    const moved = await Promise.all([
      this.db().collection('engineRunTraces').updateMany({ ownerId: from, ...runs }, { $set: { ownerId: to } }),
      this.runCopies.updateMany({ ownerId: from, ...runs }, { $set: { ownerId: to } }),
      this.turnLogs.updateMany({ ownerId: from, ...turns }, { $set: { ownerId: to } }),
      this.runEffort.updateMany({ ownerId: from, ...runs }, { $set: { ownerId: to } }),
      this.runEndings.updateMany({ ownerId: from, ...runs }, { $set: { ownerId: to } }),
      this.runGrants.updateMany({ ownerId: from, ...runs }, { $set: { ownerId: to } }),
      this.poisoningSignals.updateMany({ ownerId: from, ...runs }, { $set: { ownerId: to } }),
    ]);
    return moved.reduce((total, result) => total + result.modifiedCount, 0);
  }

  async getMcpToolHints(ownerId: string): Promise<McpToolHint[]> {
    const docs = await this.mcpToolHints.find({ ownerId }).toArray();
    return docs.map(({ _id, ...hint }) => hint as unknown as McpToolHint);
  }

  async deleteMcpToolHint(ownerId: string, server: string, tool: string): Promise<void> {
    await this.mcpToolHints.deleteOne({ _id: hintKey(ownerId, server, tool) });
  }

  async getMcpRequests(ownerId: string, conversationId?: string): Promise<McpRequest[]> {
    const query = conversationId === undefined ? { ownerId } : { ownerId, conversationId };
    const docs = await this.mcpRequests.find(query).sort({ createdAt: 1 }).toArray();
    return docs.map((d: Record<string, unknown>) => fromDoc<McpRequest>(d));
  }

  async getMcpRequest(ownerId: string, id: string): Promise<McpRequest | undefined> {
    const doc = await this.mcpRequests.findOne({ _id: id, ownerId });
    return doc ? fromDoc<McpRequest>(doc as Record<string, unknown>) : undefined;
  }

  async getActionProposals(ownerId: string, filter: { conversationId?: string | undefined; treeId?: string | undefined } = {}): Promise<ActionProposal[]> {
    const query: Record<string, unknown> = { ownerId };
    if (filter.conversationId !== undefined) query.conversationId = filter.conversationId;
    if (filter.treeId !== undefined) query.treeId = filter.treeId;
    const docs = await this.actionProposals.find(query).sort({ createdAt: 1 }).toArray();
    return docs.map((d: Record<string, unknown>) => fromDoc<ActionProposal>(d));
  }

  async getActionProposal(ownerId: string, id: string): Promise<ActionProposal | undefined> {
    const doc = await this.actionProposals.findOne({ _id: id, ownerId });
    return doc ? fromDoc<ActionProposal>(doc as Record<string, unknown>) : undefined;
  }

  async saveActionProposal(proposal: ActionProposal): Promise<void> {
    const { _id: id, rest } = keyedDoc(proposal);
    await this.actionProposals.replaceOne({ _id: id }, rest, { upsert: true });
  }

  async getActionProposalsInStatus(status: ActionStatus): Promise<ActionProposal[]> {
    const docs = await this.actionProposals.find({ status }).sort({ createdAt: 1 }).toArray();
    return docs.map((d: Record<string, unknown>) => fromDoc<ActionProposal>(d));
  }

  async moveActionProposal(from: readonly ActionStatus[], next: ActionProposal): Promise<boolean> {
    const { _id: id, rest } = keyedDoc(next);
    const moved = await this.actionProposals.replaceOne({ _id: id, ownerId: next.ownerId, status: { $in: [...from] } }, rest);
    return moved.matchedCount === 1;
  }

  async getExtensionSettings(ownerId: string): Promise<ExtensionSettings | undefined> {
    const doc = await this.extensionSettings.findOne({ _id: ownerId as never });
    if (!doc) return undefined;
    const { _id, ...rest } = doc as Record<string, unknown>;
    return { ...(rest as Omit<ExtensionSettings, 'ownerId'>), ownerId: String(_id) };
  }

  async getAuthoredExtensions(ownerId: string, tx?: Tx): Promise<AuthoredExtension[]> {
    const docs = await this.authoredExtensions.find({ ownerId }, sessionOf(tx)).toArray();
    return docs.map((doc) => {
      const { _id, ...rest } = doc as Record<string, unknown>;
      return rest as unknown as AuthoredExtension;
    });
  }

  async saveAuthoredExtension(extension: AuthoredExtension, tx?: Tx): Promise<void> {
    await this.authoredExtensions.replaceOne({ _id: `${extension.ownerId}:${extension.id}` as never }, extension, { upsert: true, ...sessionOf(tx) });
  }

  async deleteAuthoredExtension(ownerId: string, id: string): Promise<void> {
    await this.authoredExtensions.deleteOne({ _id: `${ownerId}:${id}` as never });
  }

  async saveExtensionSettings(settings: ExtensionSettings): Promise<void> {
    const { ownerId, ...rest } = settings;
    await this.extensionSettings.replaceOne({ _id: ownerId as never }, rest, { upsert: true });
  }

  async getAutoModeSettings(ownerId: string): Promise<AutoModeSettings | undefined> {
    const doc = await this.autoModeSettings.findOne({ _id: ownerId as never });
    if (!doc) return undefined;
    const { _id, ...rest } = doc as Record<string, unknown>;
    return { ...(rest as Omit<AutoModeSettings, 'ownerId'>), ownerId: String(_id) };
  }

  async saveAutoModeSettings(settings: AutoModeSettings): Promise<void> {
    const { ownerId, ...rest } = settings;
    await this.autoModeSettings.replaceOne({ _id: ownerId as never }, rest, { upsert: true });
  }

  async saveMcpRequest(request: McpRequest): Promise<void> {
    const { _id: id, rest } = keyedDoc(request);
    await this.mcpRequests.replaceOne({ _id: id }, rest, { upsert: true });
  }

  async moveMcpRequest(from: readonly McpRequestStatus[], next: McpRequest): Promise<boolean> {
    const { _id: id, rest } = keyedDoc(next);
    const moved = await this.mcpRequests.replaceOne({ _id: id, ownerId: next.ownerId, status: { $in: [...from] } }, rest);
    return moved.matchedCount === 1;
  }

  async getProcedure(ownerId: string, id: string, tx?: Tx): Promise<ProcedureSource | undefined> {
    const doc = await this.procedures.findOne({ _id: procedureKey(ownerId, id) }, sessionOf(tx));
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return rest as unknown as ProcedureSource;
  }

  async getProcedures(ownerId?: string, tx?: Tx): Promise<ProcedureSource[]> {
    const filter = ownerId === undefined ? {} : { $or: [{ ownerId }, { ownerId: { $exists: false } }] };
    const docs = await this.procedures.find(filter, sessionOf(tx)).toArray();
    return docs.map((doc) => {
      const { _id, ...rest } = doc;
      return rest as unknown as ProcedureSource;
    });
  }

  async saveProcedure(source: ProcedureSource, tx?: Tx): Promise<void> {
    await this.procedures.replaceOne(
      { _id: procedureKey(source.ownerId, source.id) },
      { ...source },
      { upsert: true, ...sessionOf(tx) },
    );
  }

  async saveCopyOfRun(copy: CopyOfRun): Promise<void> {
    await this.runCopies.replaceOne({ _id: copy.runId }, { ...copy }, { upsert: true });
  }

  async getCopyOfRun(ownerId: string, runId: string): Promise<CopyOfRun | undefined> {
    const doc = await this.runCopies.findOne({ _id: runId, ownerId });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return rest as unknown as CopyOfRun;
  }

  async saveRunTraces(traces: StoredNodeTrace[]): Promise<void> {
    if (traces.length === 0) return;
    await this.runTraces.bulkWrite(traces.map((trace) => ({
      replaceOne: {
        filter: { _id: runTraceKey(trace.runId, trace.sequence) },
        replacement: { ...trace },
        upsert: true,
      },
    })));
  }

  async saveRunEffort(effort: RunEffort): Promise<void> {
    await this.runEffort.replaceOne({ _id: effort.runId }, { ...effort }, { upsert: true });
  }

  async getRunEffort(ownerId: string, procedureId: string, modelKey?: string): Promise<RunEffort[]> {
    const docs = await this.runEffort
      .find({ ownerId, procedureId, ...(modelKey ? { modelKey } : {}) })
      .sort({ finishedAt: -1 })
      .limit(500)
      .toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as RunEffort);
  }

  async appendTurnLog(entry: TurnLogEntry): Promise<void> {
    await this.turnLogs.insertOne({ ...entry, at: new Date(entry.at) });
  }

  async getTurnLog(ownerId: string, turnId: string, after: number): Promise<TurnLogEntry[]> {
    const docs = await this.turnLogs.find({ ownerId, turnId, seq: { $gt: after } }).sort({ seq: 1 }).toArray();
    return docs.map(({ _id, at, ...rest }) => ({ ...rest, at: (at as Date).toISOString() }) as unknown as TurnLogEntry);
  }

  async getTurnLogMarks(ownerId: string, turnId: string, types: readonly string[]): Promise<RunMark[]> {
    const field = (name: string) => ({ $ifNull: [`$events.${name}`, '$$REMOVE'] });
    return (await this.turnLogs.aggregate([
      { $match: { ownerId, turnId } },
      { $sort: { seq: 1 } },
      { $unwind: '$events' },
      { $match: { 'events.type': { $in: [...types] } } },
      { $project: {
        _id: 0,
        type: '$events.type',
        runId: '$events.runId',
        parentRunId: field('parentRunId'),
        agentId: field('agentId'),
        callId: field('callId'),
        tool: field('tool'),
        level: field('level'),
        message: { $cond: [{ $eq: [{ $type: '$events.message' }, 'string'] }, { $substrCP: ['$events.message', 0, MARK_MESSAGE_CHARS] }, '$$REMOVE'] },
      } },
    ]).toArray()) as unknown as RunMark[];
  }

  async recentTurns(ownerId: string, since: string, limit: number): Promise<TurnLogEntry[]> {
    const docs = await this.turnLogs.find({ ownerId, seq: 1, at: { $gte: new Date(since) } }).sort({ at: -1 }).limit(limit).toArray();
    return docs.map(({ _id, at, ...rest }) => ({ ...rest, at: (at as Date).toISOString() }) as unknown as TurnLogEntry);
  }

  async lastTurnLogSeq(turnId: string): Promise<number> {
    const [last] = await this.turnLogs.find({ turnId }).sort({ seq: -1 }).limit(1).toArray();
    return (last?.seq as number | undefined) ?? 0;
  }

  async getRunTraces(ownerId: string, runId: string): Promise<StoredNodeTrace[]> {
    const docs = await this.runTraces.find({ ownerId, runId }).sort({ sequence: 1 }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as StoredNodeTrace);
  }

  async deleteProcedure(ownerId: string | undefined, id: string, tx?: Tx): Promise<void> {
    await this.procedures.deleteOne({ _id: procedureKey(ownerId, id) }, sessionOf(tx));
  }

  async getEnginePersonas(ownerId?: string, tx?: Tx): Promise<EnginePersona[]> {
    const filter = ownerId === undefined ? {} : { $or: [{ ownerId }, { ownerId: { $exists: false } }] };
    const docs = await this.enginePersonas.find(filter, sessionOf(tx)).toArray();
    return docs.map((doc) => {
      const { _id, ...rest } = doc;
      return rest as unknown as EnginePersona;
    });
  }

  async getEngineTools(ownerId?: string): Promise<EngineTool[]> {
    const filter = ownerId === undefined ? {} : { $or: [{ ownerId }, { ownerId: { $exists: false } }] };
    const docs = await this.engineTools.find(filter).toArray();
    return docs.map((doc) => {
      const { _id, ...rest } = doc;
      return rest as unknown as EngineTool;
    });
  }

  async saveEngineTool(tool: EngineTool): Promise<void> {
    await this.engineTools.replaceOne(
      { _id: `${tool.ownerId ?? 'builtin'}:${tool.name}` },
      { ...tool },
      { upsert: true },
    );
  }

  async deleteEngineTool(ownerId: string | undefined, name: string): Promise<void> {
    await this.engineTools.deleteOne({ _id: `${ownerId ?? 'builtin'}:${name}` });
  }

  async saveEnginePersona(persona: EnginePersona, tx?: Tx): Promise<void> {
    await this.enginePersonas.replaceOne(
      { _id: `${persona.ownerId ?? 'builtin'}:${persona.slug}` },
      { ...persona },
      { upsert: true, ...sessionOf(tx) },
    );
  }

  async deleteEnginePersona(ownerId: string | undefined, slug: string, tx?: Tx): Promise<void> {
    await this.enginePersonas.deleteOne({ _id: `${ownerId ?? 'builtin'}:${slug}` }, sessionOf(tx));
  }

  async getPublishedWorkspace(ownerId: string, treeId: string): Promise<PublishedWorkspace | undefined> {
    const doc = await this.publishedWorkspaces.findOne({ _id: `${ownerId}:${treeId}` });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return rest as unknown as PublishedWorkspace;
  }

  async savePublishedWorkspace(workspace: PublishedWorkspace): Promise<void> {
    await this.publishedWorkspaces.replaceOne({ _id: `${workspace.ownerId}:${workspace.treeId}` }, { ...workspace }, { upsert: true });
  }

  async getPublishedWorkspaces(ownerId: string): Promise<PublishedWorkspace[]> {
    const docs = await this.publishedWorkspaces.find({ ownerId }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as PublishedWorkspace);
  }

  async deletePublishedWorkspace(ownerId: string, treeId: string): Promise<void> {
    await this.publishedWorkspaces.deleteOne({ _id: `${ownerId}:${treeId}` });
  }

  async getMcpServers(ownerId: string): Promise<McpServerRecord[]> {
    const docs = await this.mcpServers.find({ ownerId }).sort({ name: 1 }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as McpServerRecord);
  }

  async saveMcpServer(server: McpServerRecord): Promise<void> {
    await this.mcpServers.replaceOne({ _id: `${server.ownerId}:${server.id}` }, { ...server }, { upsert: true });
  }

  async deleteMcpServer(ownerId: string, id: string): Promise<void> {
    await this.mcpServers.deleteOne({ _id: `${ownerId}:${id}` });
  }

  async getWorkspaceDependencies(ownerId: string): Promise<WorkspaceDependency[]> {
    const docs = await this.workspaceDependencies.find({ ownerId }).sort({ name: 1 }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as WorkspaceDependency);
  }

  async saveWorkspaceDependency(dependency: WorkspaceDependency & { ownerId: string }): Promise<void> {
    await this.workspaceDependencies.replaceOne({ _id: `${dependency.ownerId}:${dependency.name}` }, { ...dependency }, { upsert: true });
  }

  async deleteWorkspaceDependency(ownerId: string, name: string): Promise<void> {
    await this.workspaceDependencies.deleteOne({ _id: `${ownerId}:${name}` });
  }

  async getToolGrants(ownerId: string, tx?: Tx): Promise<ToolGrant[]> {
    const docs = await this.toolGrants.find({ ownerId }, sessionOf(tx)).sort({ grantedAt: 1, _id: 1 }).toArray();
    return docs.map(({ _id, ...rest }) => rest as unknown as ToolGrant);
  }

  async saveToolGrant(grant: ToolGrant & { ownerId: string }, tx?: Tx): Promise<void> {
    await this.toolGrants.replaceOne({ _id: toolGrantKey(grant.ownerId, grant.agent, grant.tool, grant.kind) }, { ...grant }, { upsert: true, ...sessionOf(tx) });
  }

  async deleteToolGrant(ownerId: string, agent: string, tool: string, kind?: GrantKind | undefined, tx?: Tx): Promise<void> {
    await this.toolGrants.deleteOne({ _id: toolGrantKey(ownerId, agent, tool, kind) }, sessionOf(tx));
  }

  async deleteToolGrantsFor(ownerId: string | undefined, of: { agent?: string; tool?: string; kind?: GrantKind | undefined }, tx?: Tx): Promise<number> {
    const filter = { ...(ownerId === undefined ? {} : { ownerId }), ...(of.agent ? { agent: of.agent } : {}), ...(of.tool ? { tool: of.tool } : {}), ...kindFilter(of.kind) };
    return (await this.toolGrants.deleteMany(filter, sessionOf(tx))).deletedCount;
  }
}
