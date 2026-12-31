import { asStored } from '../../platform/testing/as-stored.js';
import type { ActionProposal, ActionStatus, McpRequest, McpRequestStatus } from '@koala/harness-types';
import type { PersonaRecord as EnginePersona, ToolDefinition as EngineTool, GrantKind, ToolGrant, WorkspaceDependency } from '@koala/agent-engine';
import type { RunEffort } from '@koala/agent-engine/procedure';
import { collectionIn, copied, type Collections } from '../../platform/testing/memory-records.js';
import type { Watching } from '../../platform/lib/change-streams.js';
import type { AuthoredExtension } from '../lib/authored-extensions.js';
import { withoutUnkeptAttachments } from '../lib/attachments.js';
import type { AutoModeSettings } from '../lib/auto-mode.js';
import { changedMessage, closeTurn, type Conversation, type ConversationAdditions, type ConversationMessage, type ConversationPicks, type MessageChange, openTurn, type TurnClosing, type TurnOpening } from '../lib/conversations.js';
import type { DefinitionHead, DefinitionKind, DefinitionVersion, KeptContents, NewDefinitionVersion } from '../lib/definition-versions.js';
import type { ExtensionSettings } from '../lib/extension-settings.js';
import type { McpServerRecord } from '../lib/mcp-servers.js';
import type { McpToolHint } from '../lib/mcp-tool-hints.js';
import { PRINTS_KEPT, type PoisoningSignal, type ReadsPart, type RunReads, type SignalState } from '../lib/poisoning.js';
import { type ProcedureSource, procedureKey } from '../lib/procedure-source.js';
import type { PublishedWorkspace } from '../lib/published-workspace.js';
import type { CopyOfRun } from '../lib/run-copy.js';
import type { Handover, HeldRunToken, RunGrant } from '../lib/run-grants.js';
import { type RoomMark, type RoomRead, roomReadId } from '../lib/room-reads.js';
import { type StoredNodeTrace, runTraceKey } from '../lib/run-traces.js';
import { MARK_MESSAGE_CHARS, type RunMark, type TurnLogEntry, type TurnPlace } from '../lib/turn-log.js';
import type { WorkspaceImageSpec } from '../lib/workspace-image-seeds.js';
import type { EngineStore, RunEnding } from '../store.js';

const stored = <T>(value: T): T => asStored(value) as T;

const rankOf = (value: unknown): number => {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number') return 1;
  if (typeof value === 'string') return 2;
  if (typeof value === 'boolean') return 4;
  if (value instanceof Date) return 5;
  return 3;
};

function compareValues(a: unknown, b: unknown): number {
  const ranks = rankOf(a) - rankOf(b);
  if (ranks !== 0) return ranks;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return Buffer.compare(Buffer.from(a), Buffer.from(b));
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return 0;
}

type SortKey<T> = readonly [(row: T) => unknown, 1 | -1];

const sorted = <T>(rows: readonly T[], ...keys: readonly SortKey<T>[]): T[] =>
  [...rows].sort((a, b) => {
    for (const [field, direction] of keys) {
      const order = compareValues(field(a), field(b)) * direction;
      if (order !== 0) return order;
    }
    return 0;
  });

const withValues = (existing: readonly string[] | undefined, adding: readonly string[]): string[] => {
  const values = [...(existing ?? [])];
  for (const value of adding) if (!values.includes(value)) values.push(value);
  return values;
};

class Rows<T extends object> {
  constructor(private readonly rows: Map<string, T> = new Map<string, T>()) {}

  all(): T[] {
    return [...this.rows.values()].map(copied);
  }

  keyed(): Array<[string, T]> {
    return [...this.rows.entries()].map(([key, row]) => [key, copied(row)]);
  }

  get(key: string): T | undefined {
    const row = this.rows.get(key);
    return row ? copied(row) : undefined;
  }

  has(key: string): boolean {
    return this.rows.has(key);
  }

  put(key: string, row: T): void {
    this.rows.set(key, stored(row));
  }

  delete(key: string): boolean {
    return this.rows.delete(key);
  }

  deleteWhere(matches: (row: T) => boolean): number {
    let deleted = 0;
    for (const [key, row] of this.rows) {
      if (!matches(row)) continue;
      this.rows.delete(key);
      deleted += 1;
    }
    return deleted;
  }

  change(key: string, change: (row: T) => T): boolean {
    const row = this.rows.get(key);
    if (!row) return false;
    this.rows.set(key, stored(change(copied(row))));
    return true;
  }

  changeWhere(matches: (row: T) => boolean, change: (row: T) => T): number {
    let changed = 0;
    for (const [key, row] of this.rows) {
      if (!matches(row)) continue;
      this.rows.set(key, stored(change(copied(row))));
      changed += 1;
    }
    return changed;
  }
}

type StoredTurn = Omit<TurnLogEntry, 'at' | 'events'> & { at: Date; events: Array<Readonly<Record<string, unknown>>> };
type StoredReads = Omit<RunReads, 'key'>;

const toolGrantKey = (ownerId: string, agent: string, tool: string, kind?: GrantKind | undefined): string => (kind === 'server' || kind === 'agent' ? `${ownerId}:${agent}:${kind}:${tool}` : `${ownerId}:${agent}:${tool}`);
const kindMatches = (kind: GrantKind | undefined, grant: ToolGrant): boolean => (kind === 'tool' ? grant.kind !== 'server' && grant.kind !== 'agent' : kind ? grant.kind === kind : true);
const sharedOr = (ownerId: string | undefined, row: { ownerId?: string | undefined }): boolean => ownerId === undefined || row.ownerId === ownerId || !('ownerId' in row);
const turnOut = ({ at, ...rest }: StoredTurn): TurnLogEntry => ({ ...rest, at: at.toISOString() }) as unknown as TurnLogEntry;
const readsOut = (key: string, row: StoredReads): RunReads => ({ key, ...row });

export class MemoryEngineStore implements EngineStore {

  private readonly actionProposals: Rows<ActionProposal>;
  private readonly authoredExtensions: Rows<AuthoredExtension>;
  private readonly autoModeSettings: Rows<AutoModeSettings>;
  private readonly conversations: Rows<Conversation>;
  private readonly enginePersonas: Rows<EnginePersona>;
  private readonly definitionContents: Rows<KeptContents>;
  private readonly definitionHeads: Rows<DefinitionHead>;
  private readonly definitionVersions: Rows<DefinitionVersion>;
  private readonly engineTools: Rows<EngineTool>;
  private readonly extensionSettings: Rows<ExtensionSettings>;
  private readonly mcpRequests: Rows<McpRequest>;
  private readonly mcpServers: Rows<McpServerRecord>;
  private readonly procedures: Rows<ProcedureSource>;
  private readonly publishedWorkspaces: Rows<PublishedWorkspace>;
  private readonly roomReads: Rows<RoomRead>;
  private readonly runEffort: Rows<RunEffort>;
  private readonly runCopies: Rows<CopyOfRun>;
  private readonly runGrants: Rows<RunGrant>;
  private readonly runTokens = new Map<string, Map<string, HeldRunToken>>();
  private readonly runEndings: Rows<RunEnding>;
  private readonly runReads: Rows<StoredReads>;
  private readonly poisoningSignals: Rows<PoisoningSignal>;
  private readonly runTraces: Rows<StoredNodeTrace>;
  private readonly toolGrants: Rows<ToolGrant>;
  private readonly turnLogs: Map<string, StoredTurn>;
  private readonly workspaceDependencies: Rows<WorkspaceDependency & { ownerId: string }>;
  private readonly workspaceImages: Rows<WorkspaceImageSpec>;

  constructor(collections: Collections = new Map()) {
    this.conversations = new Rows(collectionIn<Conversation>(collections, 'conversations'));
    this.actionProposals = new Rows(collectionIn<ActionProposal>(collections, 'actionProposals'));
    this.authoredExtensions = new Rows(collectionIn<AuthoredExtension>(collections, 'authoredExtensions'));
    this.autoModeSettings = new Rows(collectionIn<AutoModeSettings>(collections, 'autoModeSettings'));
    this.enginePersonas = new Rows(collectionIn<EnginePersona>(collections, 'enginePersonas'));
    this.definitionContents = new Rows(collectionIn<KeptContents>(collections, 'definitionContents'));
    this.definitionHeads = new Rows(collectionIn<DefinitionHead>(collections, 'definitionHeads'));
    this.definitionVersions = new Rows(collectionIn<DefinitionVersion>(collections, 'definitionVersions'));
    this.engineTools = new Rows(collectionIn<EngineTool>(collections, 'engineTools'));
    this.extensionSettings = new Rows(collectionIn<ExtensionSettings>(collections, 'extensionSettings'));
    this.mcpRequests = new Rows(collectionIn<McpRequest>(collections, 'mcpRequests'));
    this.mcpServers = new Rows(collectionIn<McpServerRecord>(collections, 'mcpServers'));
    this.procedures = new Rows(collectionIn<ProcedureSource>(collections, 'procedures'));
    this.publishedWorkspaces = new Rows(collectionIn<PublishedWorkspace>(collections, 'publishedWorkspaces'));
    this.roomReads = new Rows(collectionIn<RoomRead>(collections, 'roomReads'));
    this.runEffort = new Rows(collectionIn<RunEffort>(collections, 'engineRunEffort'));
    this.runCopies = new Rows(collectionIn<CopyOfRun>(collections, 'engineRunCopies'));
    this.runGrants = new Rows(collectionIn<RunGrant>(collections, 'runGrants'));
    this.runEndings = new Rows(collectionIn<RunEnding>(collections, 'runEndings'));
    this.runReads = new Rows(collectionIn<StoredReads>(collections, 'runReads'));
    this.poisoningSignals = new Rows(collectionIn<PoisoningSignal>(collections, 'poisoningSignals'));
    this.runTraces = new Rows(collectionIn<StoredNodeTrace>(collections, 'engineRunTraces'));
    this.toolGrants = new Rows(collectionIn<ToolGrant>(collections, 'toolGrants'));
    this.workspaceDependencies = new Rows(collectionIn<WorkspaceDependency & { ownerId: string }>(collections, 'workspaceDependencies'));
    this.workspaceImages = new Rows(collectionIn<WorkspaceImageSpec>(collections, 'workspaceImages'));
    this.turnLogs = collectionIn<StoredTurn>(collections, 'turnLogs');
  }

  private get turnRows(): StoredTurn[] {
    return [...this.turnLogs.values()];
  }

  async ensureIndexes(): Promise<void> {}

  private readonly versionWatchers = new Set<(version: DefinitionVersion) => void>();

  async addDefinitionVersion(version: NewDefinitionVersion, replaces: number): Promise<DefinitionVersion> {
    const { ownerId, kind, id, name, at } = version;
    const key = `${ownerId}:${kind}:${id}`;
    const last = Math.max(this.definitionHeads.get(key)?.last ?? 0, replaces) + 1;
    this.definitionHeads.put(key, { ownerId, kind, id, last, name, at });
    const added: DefinitionVersion = { ...version, number: last };
    this.definitionVersions.put(`${key}:${last}`, added);
    for (const watcher of this.versionWatchers) queueMicrotask(() => watcher(copied(added)));
    return copied(added);
  }

  async getDefinitionVersions(ownerId: string, kind: DefinitionKind, id: string): Promise<DefinitionVersion[]> {
    return sorted(this.definitionVersions.all().filter((version) => version.ownerId === ownerId && version.kind === kind && version.id === id), [(version) => version.number, -1]);
  }

  async getDefinitionHeads(ownerId: string, kind: DefinitionKind): Promise<DefinitionHead[]> {
    return this.definitionHeads.all().filter((head) => head.ownerId === ownerId && head.kind === kind);
  }

  async keepDefinitionContents(contents: KeptContents): Promise<void> {
    const key = `${contents.ownerId}:${contents.name}`;
    if (!this.definitionContents.has(key)) this.definitionContents.put(key, contents);
  }

  async getDefinitionContents(ownerId: string, name: string): Promise<KeptContents | undefined> {
    return this.definitionContents.get(`${ownerId}:${name}`);
  }

  async keepAllDefinitionContents(contents: readonly KeptContents[]): Promise<void> {
    for (const one of contents) await this.keepDefinitionContents(one);
  }

  async getDefinitionContentsNamed(ownerId: string, names: readonly string[]): Promise<KeptContents[]> {
    return [...new Set(names)].flatMap((name) => this.definitionContents.get(`${ownerId}:${name}`) ?? []);
  }

  watchDefinitionVersions(on: (version: DefinitionVersion) => void): Watching {
    this.versionWatchers.add(on);
    return { ready: Promise.resolve(), close: async () => { this.versionWatchers.delete(on); } };
  }

  async saveRunGrant(grant: RunGrant): Promise<void> {
    this.runGrants.put(grant.id, { ...grant, ...(this.runGrants.get(grant.id)?.aboutBuilds ? { aboutBuilds: true } : {}) });
  }

  async markTurnAboutBuilds(turnId: string): Promise<void> {
    const grant = await this.getRunGrantOfRun(turnId);
    if (grant) this.runGrants.put(grant.id, { ...grant, aboutBuilds: true });
  }

  async turnAboutBuilds(turnId: string): Promise<boolean> {
    return (await this.getRunGrantOfRun(turnId))?.aboutBuilds === true;
  }

  async swapRunGrantToken(grantId: string, token: HeldRunToken, fromTurn: number): Promise<boolean> {
    const grant = this.runGrants.get(grantId);
    const held = this.runTokens.get(grantId) ?? new Map<string, HeldRunToken>();
    if (grant?.state !== 'live' || (held.get(token.key)?.turn ?? 0) !== fromTurn) return false;
    held.set(token.key, copied(token));
    this.runTokens.set(grantId, held);
    return true;
  }

  async getRunGrantTokens(grantId: string): Promise<HeldRunToken[]> {
    return [...(this.runTokens.get(grantId)?.values() ?? [])].map(copied);
  }

  async dropRunGrantToken(grantId: string, key: string): Promise<void> {
    const held = this.runTokens.get(grantId);
    held?.delete(key);
    if (held?.size === 0) this.runTokens.delete(grantId);
  }

  async getRunGrantsHoldingTokens(): Promise<string[]> {
    return [...this.runTokens.keys()].filter((grantId) => this.runGrants.has(grantId));
  }

  async getRunGrant(id: string): Promise<RunGrant | undefined> {
    return this.runGrants.get(id);
  }

  async deleteRunGrant(id: string): Promise<void> {
    this.runGrants.delete(id);
    this.runTokens.delete(id);
  }

  async getRunGrantOfRun(runId: string): Promise<RunGrant | undefined> {
    return this.runGrants.all().find((grant) => grant.runId === runId);
  }

  async getLiveRunGrants(personId: string): Promise<RunGrant[]> {
    return this.runGrants.all().filter((grant) => grant.personId === personId && grant.state === 'live');
  }

  async openRunReads(key: string, ownerId: string, runId: string, fpKey: string, at: string): Promise<RunReads> {
    const existing = this.runReads.get(key);
    const opened: StoredReads = existing
      ? { ...existing, runs: withValues(existing.runs, [runId]), lastReadAt: at }
      : { ownerId, fpKey, classes: [], private: [], outside: [], hosts: [], runs: [runId], lastReadAt: at };
    this.runReads.put(key, opened);
    return readsOut(key, copied(opened));
  }

  async addRunReads(key: string, part: ReadsPart, at: string): Promise<void> {
    if (!part.classes.length && !part.private.length && !part.outside.length && !part.hosts.length && !part.readRuns?.length) return;
    this.runReads.change(key, (reads) => ({
      ...reads,
      classes: withValues(reads.classes, part.classes) as RunReads['classes'],
      hosts: withValues(reads.hosts, part.hosts),
      readRuns: withValues(reads.readRuns, part.readRuns ?? []),
      private: [...(reads.private ?? []), ...part.private].slice(-PRINTS_KEPT),
      outside: [...(reads.outside ?? []), ...part.outside].slice(-PRINTS_KEPT),
      lastReadAt: at,
    }));
  }

  async getRunReadsOfRuns(runIds: readonly string[]): Promise<RunReads[]> {
    if (!runIds.length) return [];
    return this.runReads.keyed().filter(([, reads]) => reads.runs.some((run) => runIds.includes(run))).map(([key, reads]) => readsOut(key, reads));
  }

  async dateRunReads(): Promise<number> {
    return 0;
  }

  private readonly signalWatchers = new Set<() => void>();

  async savePoisoningSignal(signal: PoisoningSignal): Promise<boolean> {
    if (this.poisoningSignals.has(signal.id)) return false;
    this.poisoningSignals.put(signal.id, signal);
    for (const watcher of this.signalWatchers) queueMicrotask(() => watcher());
    return true;
  }

  watchPoisoningSignals(on: () => void): Watching {
    this.signalWatchers.add(on);
    return { ready: Promise.resolve(), close: async () => { this.signalWatchers.delete(on); } };
  }

  async getPoisoningSignals(ownerId: string, filter: { state?: SignalState | undefined; runIds?: readonly string[] | undefined } = {}): Promise<PoisoningSignal[]> {
    const { state, runIds } = filter;
    const found = this.poisoningSignals.all().filter((signal) => signal.ownerId === ownerId && (!state || signal.state === state) && (!runIds || runIds.includes(signal.runId)));
    return sorted(found, [(signal) => signal.at, -1]);
  }

  async getPoisoningSignal(ownerId: string, id: string): Promise<PoisoningSignal | undefined> {
    const signal = this.poisoningSignals.get(id);
    return signal?.ownerId === ownerId ? signal : undefined;
  }

  async setPoisoningSignalState(ownerId: string, id: string, state: SignalState, because?: string | undefined): Promise<boolean> {
    if (this.poisoningSignals.get(id)?.ownerId !== ownerId) return false;
    return this.poisoningSignals.change(id, (signal) => ({ ...signal, state, ...(because ? { dismissedBecause: because } : {}) }));
  }

  async getUntoldPoisoningSignals(): Promise<PoisoningSignal[]> {
    return sorted(this.poisoningSignals.all().filter((signal) => !('toldAt' in signal)), [(signal) => signal.at, 1]);
  }

  async markPoisoningSignalTold(id: string, at: string): Promise<void> {
    this.poisoningSignals.change(id, (signal) => ({ ...signal, toldAt: at }));
  }

  async saveRunEnded(ending: RunEnding): Promise<void> {
    const { runId, ownerId, ...rest } = ending;
    this.runEndings.put(runId, stored({ ...(this.runEndings.get(runId) ?? {}), runId, ownerId, ...rest }));
  }

  async saveRunHandover(ownerId: string, runId: string, handover: Handover): Promise<void> {
    this.runEndings.put(runId, { ...(this.runEndings.get(runId) ?? {}), runId, ownerId, handover });
  }

  async getRunEndings(ownerId: string, runIds: readonly string[]): Promise<RunEnding[]> {
    if (runIds.length === 0) return [];
    return this.runEndings.all().filter((ending) => ending.ownerId === ownerId && runIds.includes(ending.runId));
  }

  async getConversations(): Promise<Conversation[]> {
    return this.conversations.all();
  }

  async getConversation(ownerId: string, id: string): Promise<Conversation | undefined> {
    const conversation = this.conversations.get(id);
    return conversation?.ownerId === ownerId ? conversation : undefined;
  }

  private changeOwnConversation(ownerId: string, id: string, change: (conversation: Conversation) => Conversation): boolean {
    if (this.conversations.get(id)?.ownerId !== ownerId) return false;
    return this.conversations.change(id, change);
  }

  async allowToolInConversation(ownerId: string, conversationId: string, tool: string): Promise<boolean> {
    return this.changeOwnConversation(ownerId, conversationId, (conversation) => ({ ...conversation, allowedTools: withValues(conversation.allowedTools, [tool]) }));
  }

  async setConversationAutoMode(ownerId: string, conversationId: string, on: boolean): Promise<boolean> {
    return this.changeOwnConversation(ownerId, conversationId, (conversation) => {
      if (on) return { ...conversation, autoMode: true };
      const { autoMode: _off, ...rest } = conversation;
      return rest;
    });
  }

  async bindConversation(ownerId: string, conversationId: string, binding: { treeId: string; projectId?: string | undefined }, _tx?: unknown): Promise<boolean> {
    const conversation = this.conversations.get(conversationId);
    if (!conversation || conversation.ownerId !== ownerId || 'treeId' in conversation) return false;
    const set = { treeId: binding.treeId, ...(binding.projectId ? { projectId: binding.projectId } : {}), updatedAt: new Date().toISOString() };
    return this.conversations.change(conversationId, (current) => ({ ...current, ...set }));
  }

  async appendMessage(ownerId: string, conversationId: string, message: ConversationMessage): Promise<boolean> {
    return this.changeOwnConversation(ownerId, conversationId, (conversation) => ({ ...conversation, messages: [...(conversation.messages ?? []), message], updatedAt: message.at }));
  }

  async appendNotice(ownerId: string, conversationId: string, message: ConversationMessage): Promise<boolean> {
    const { notice } = message;
    if (!notice) return false;
    const conversation = this.conversations.get(conversationId);
    if (!conversation || conversation.ownerId !== ownerId) return false;
    if ((conversation.messages ?? []).some((said) => said.notice?.key === notice.key)) return false;
    return this.conversations.change(conversationId, (current) => ({ ...current, messages: [...(current.messages ?? []), message], updatedAt: message.at }));
  }

  async changeMessage(ownerId: string, conversationId: string, messageId: string, change: MessageChange): Promise<boolean> {
    const found = this.conversations.get(conversationId)?.messages.find((message) => message.id === messageId);
    if (!found) return false;
    const next = changedMessage(found, change);
    if ('status' in next || next === found) return false;
    return this.changeOwnConversation(ownerId, conversationId, (conversation) => ({ ...conversation, messages: conversation.messages.map((message) => (message.id === messageId ? next : message)) }));
  }

  async turnPlace(turnId: string): Promise<TurnPlace | undefined> {
    const grant = this.runGrants.all().find((held) => held.runId === turnId);
    if (!grant) return undefined;
    const { conversationId } = grant.scope;
    const conversation = conversationId ? this.conversations.get(conversationId) : undefined;
    const projectId = conversation?.ownerId === grant.ownerId ? conversation.projectId : undefined;
    return { ownerId: grant.ownerId, ...(conversationId ? { conversationId } : {}), ...(projectId ? { projectId } : {}) };
  }

  async whoseRun(runId: string): Promise<{ ownerId: string; askerId: string } | undefined> {
    const turn = this.turnRows.find((entry) => (entry.events ?? []).some((event) => event.runId === runId));
    const grants = this.runGrants.all();
    const grant = grants.find((held) => held.runId === runId) ?? grants.find((held) => held.runId === turn?.turnId && held.ownerId === turn.ownerId);
    return grant ? { ownerId: grant.ownerId, askerId: grant.personId } : undefined;
  }

  async runOrigin(ownerId: string, runId: string): Promise<{ agentId?: string | undefined; turnId: string } | undefined> {
    const started = (event: Readonly<Record<string, unknown>>): boolean => event.runId === runId && event.type === 'run.started';
    const found = this.turnRows.find((entry) => entry.ownerId === ownerId && (entry.events ?? []).some(started));
    if (!found?.turnId) return undefined;
    const agentId = found.events.find(started)?.agentId;
    return { turnId: found.turnId, ...(agentId ? { agentId: agentId as string } : {}) };
  }

  private heldOrFree(ownerId: string, id: string): Conversation | undefined {
    const held = this.conversations.get(id);
    if (held && held.ownerId !== ownerId) throw new Error('You have no conversation with that id.');
    return held;
  }

  private async changedConversation(ownerId: string, id: string, change: (conversation: Conversation) => Conversation): Promise<Conversation | undefined> {
    return this.changeOwnConversation(ownerId, id, change) ? this.conversations.get(id) : undefined;
  }

  async saveConversation(conversation: Conversation): Promise<boolean> {
    if (this.heldOrFree(conversation.ownerId, conversation.id)) return false;
    this.conversations.put(conversation.id, conversation);
    return true;
  }

  async openTurn(turn: TurnOpening): Promise<Conversation> {
    const opened = openTurn(this.heldOrFree(turn.ownerId, turn.conversationId), turn);
    this.conversations.put(opened.id, opened);
    return opened;
  }

  async closeTurn({ ownerId, conversationId, runId, reply, now, ...kept }: TurnClosing): Promise<Conversation | undefined> {
    const written = { ...reply, ...((await this.turnAboutBuilds(runId)) ? { aboutBuilds: true as const } : {}) };
    return this.changedConversation(ownerId, conversationId, (conversation) => closeTurn(conversation, runId, written, now, kept));
  }

  async changeConversation(ownerId: string, id: string, picks: ConversationPicks & { updatedAt: string }): Promise<Conversation | undefined> {
    return this.changedConversation(ownerId, id, (conversation) => ({ ...conversation, ...picks }));
  }

  async addToConversation(ownerId: string, id: string, added: ConversationAdditions, at: string): Promise<Conversation | undefined> {
    return this.changedConversation(ownerId, id, (conversation) => ({
      ...conversation,
      ...(added.mcpServers ? { mcpServers: withValues(conversation.mcpServers, added.mcpServers) } : {}),
      ...(added.platformNamespaces ? { platformNamespaces: withValues(conversation.platformNamespaces, added.platformNamespaces) } : {}),
      updatedAt: at,
    }));
  }

  async deleteConversation(id: string): Promise<void> {
    this.conversations.delete(id);
    this.roomReads.deleteWhere((read) => read.conversationId === id);
  }

  async markRoomRead(mark: RoomMark): Promise<RoomRead | undefined> {
    const { personId, conversationId, through, at } = mark;
    const id = roomReadId(mark);
    const before = this.roomReads.get(id);
    this.roomReads.put(id, { id, ownerId: personId, conversationId, through: Math.max(before?.through ?? 0, through), firstAt: before?.firstAt ?? at, seenAt: at });
    return before;
  }

  async getRoomReads(personId: string): Promise<RoomRead[]> {
    return this.roomReads.all().filter((read) => read.ownerId === personId);
  }

  async dropUnkeptAttachments(): Promise<number> {
    let changed = 0;
    for (const conversation of this.conversations.all()) {
      const messages = withoutUnkeptAttachments(conversation.messages ?? []);
      if (!messages) continue;
      this.conversations.change(conversation.id, (current) => ({ ...current, messages }));
      changed += 1;
    }
    return changed;
  }

  async getWorkspaceImages(ownerId?: string): Promise<WorkspaceImageSpec[]> {
    return this.workspaceImages.all().filter((image) => !ownerId || image.ownerId === ownerId || !('ownerId' in image));
  }

  async saveWorkspaceImage(image: WorkspaceImageSpec): Promise<void> {
    const { _id: _ignored, ...doc } = image as WorkspaceImageSpec & { _id?: unknown };
    this.workspaceImages.put(`${image.ownerId}:${image.id}`, doc);
  }

  async findRunEffort(runId: string): Promise<RunEffort | undefined> {
    return this.runEffort.get(runId);
  }

  async reownRuns(from: string, to: string, runIds?: readonly string[] | undefined): Promise<number> {
    if (runIds && runIds.length === 0) return 0;
    const named = (id: string): boolean => !runIds || runIds.includes(id);
    const moving = <T extends { ownerId?: string | undefined }>(rows: Rows<T>, runOf: (row: T) => string): number =>
      rows.changeWhere((row) => row.ownerId === from && row.ownerId !== to && named(runOf(row)), (row) => ({ ...row, ownerId: to }));
    let turns = 0;
    for (const entry of this.turnRows) {
      if (entry.ownerId !== from || entry.ownerId === to || !named(entry.turnId)) continue;
      entry.ownerId = to;
      turns += 1;
    }
    return turns
      + moving(this.runTraces, (trace) => trace.runId)
      + moving(this.runCopies, (copy) => copy.runId)
      + moving(this.runEffort, (effort) => effort.runId)
      + moving(this.runEndings, (ending) => ending.runId)
      + moving(this.runGrants, (grant) => grant.runId)
      + moving(this.poisoningSignals, (signal) => signal.runId);
  }

  async getMcpToolHints(_ownerId: string): Promise<McpToolHint[]> {
    return [];
  }

  async deleteMcpToolHint(_ownerId: string, _server: string, _tool: string): Promise<void> {}

  async getMcpRequests(ownerId: string, conversationId?: string): Promise<McpRequest[]> {
    const found = this.mcpRequests.all().filter((request) => request.ownerId === ownerId && (conversationId === undefined || request.conversationId === conversationId));
    return sorted(found, [(request) => request.createdAt, 1]);
  }

  async getMcpRequest(ownerId: string, id: string): Promise<McpRequest | undefined> {
    const request = this.mcpRequests.get(id);
    return request?.ownerId === ownerId ? request : undefined;
  }

  async getActionProposals(ownerId: string, filter: { conversationId?: string | undefined; treeId?: string | undefined } = {}): Promise<ActionProposal[]> {
    const found = this.actionProposals.all().filter((proposal) =>
      proposal.ownerId === ownerId
      && (filter.conversationId === undefined || proposal.conversationId === filter.conversationId)
      && (filter.treeId === undefined || proposal.treeId === filter.treeId));
    return sorted(found, [(proposal) => proposal.createdAt, 1]);
  }

  async getActionProposal(ownerId: string, id: string): Promise<ActionProposal | undefined> {
    const proposal = this.actionProposals.get(id);
    return proposal?.ownerId === ownerId ? proposal : undefined;
  }

  async saveActionProposal(proposal: ActionProposal): Promise<void> {
    this.actionProposals.put(proposal.id, proposal);
  }

  async getActionProposalsInStatus(status: ActionStatus): Promise<ActionProposal[]> {
    return sorted(this.actionProposals.all().filter((proposal) => proposal.status === status), [(proposal) => proposal.createdAt, 1]);
  }

  async moveActionProposal(from: readonly ActionStatus[], next: ActionProposal): Promise<boolean> {
    const stored = this.actionProposals.get(next.id);
    if (!stored || stored.ownerId !== next.ownerId || !from.includes(stored.status)) return false;
    this.actionProposals.put(next.id, next);
    return true;
  }

  async getExtensionSettings(ownerId: string): Promise<ExtensionSettings | undefined> {
    const settings = this.extensionSettings.get(ownerId);
    return settings ? { ...settings, ownerId } : undefined;
  }

  async getAuthoredExtensions(ownerId: string): Promise<AuthoredExtension[]> {
    return this.authoredExtensions.all().filter((extension) => extension.ownerId === ownerId);
  }

  async saveAuthoredExtension(extension: AuthoredExtension): Promise<void> {
    this.authoredExtensions.put(`${extension.ownerId}:${extension.id}`, extension);
  }

  async deleteAuthoredExtension(ownerId: string, id: string): Promise<void> {
    this.authoredExtensions.delete(`${ownerId}:${id}`);
  }

  async saveExtensionSettings(settings: ExtensionSettings): Promise<void> {
    this.extensionSettings.put(settings.ownerId, settings);
  }

  async getAutoModeSettings(ownerId: string): Promise<AutoModeSettings | undefined> {
    const settings = this.autoModeSettings.get(ownerId);
    return settings ? { ...settings, ownerId } : undefined;
  }

  async saveAutoModeSettings(settings: AutoModeSettings): Promise<void> {
    this.autoModeSettings.put(settings.ownerId, settings);
  }

  async saveMcpRequest(request: McpRequest): Promise<void> {
    this.mcpRequests.put(request.id, request);
  }

  async moveMcpRequest(from: readonly McpRequestStatus[], next: McpRequest): Promise<boolean> {
    const stored = this.mcpRequests.get(next.id);
    if (!stored || stored.ownerId !== next.ownerId || !from.includes(stored.status)) return false;
    this.mcpRequests.put(next.id, next);
    return true;
  }

  async getProcedure(ownerId: string, id: string): Promise<ProcedureSource | undefined> {
    return this.procedures.get(procedureKey(ownerId, id));
  }

  async getProcedures(ownerId?: string): Promise<ProcedureSource[]> {
    return this.procedures.all().filter((source) => sharedOr(ownerId, source));
  }

  async saveProcedure(source: ProcedureSource): Promise<void> {
    this.procedures.put(procedureKey(source.ownerId, source.id), source);
  }

  async saveCopyOfRun(copy: CopyOfRun): Promise<void> {
    this.runCopies.put(copy.runId, copy);
  }

  async getCopyOfRun(ownerId: string, runId: string): Promise<CopyOfRun | undefined> {
    return this.runCopies.all().find((copy) => copy.ownerId === ownerId && copy.runId === runId);
  }

  async saveRunTraces(traces: StoredNodeTrace[]): Promise<void> {
    for (const trace of traces) this.runTraces.put(runTraceKey(trace.runId, trace.sequence), trace);
  }

  async saveRunEffort(effort: RunEffort): Promise<void> {
    this.runEffort.put(effort.runId, effort);
  }

  async getRunEffort(ownerId: string, procedureId: string, modelKey?: string): Promise<RunEffort[]> {
    const found = this.runEffort.all().filter((effort) => effort.ownerId === ownerId && effort.procedureId === procedureId && (!modelKey || effort.modelKey === modelKey));
    return sorted(found, [(effort) => effort.finishedAt, -1]).slice(0, 500);
  }

  async appendTurnLog(entry: TurnLogEntry): Promise<void> {
    if (this.turnRows.some((logged) => logged.turnId === entry.turnId && logged.seq === entry.seq)) {
      throw new Error(`E11000 duplicate key error collection: turnLogs index: turnId_1_seq_1 dup key: { turnId: "${entry.turnId}", seq: ${entry.seq} }`);
    }
    this.turnLogs.set(`${entry.turnId}:${entry.seq}`, stored({ ...entry, at: new Date(entry.at) }) as unknown as StoredTurn);
  }

  async getTurnLog(ownerId: string, turnId: string, after: number): Promise<TurnLogEntry[]> {
    const found = this.turnRows.filter((entry) => entry.ownerId === ownerId && entry.turnId === turnId && entry.seq > after);
    return sorted(found, [(entry) => entry.seq, 1]).map((entry) => turnOut(copied(entry)));
  }

  async getTurnLogMarks(ownerId: string, turnId: string, types: readonly string[]): Promise<RunMark[]> {
    const entries = sorted(this.turnRows.filter((entry) => entry.ownerId === ownerId && entry.turnId === turnId), [(entry) => entry.seq, 1]);
    const marks: RunMark[] = [];
    for (const entry of entries) {
      for (const event of entry.events ?? []) {
        if (typeof event.type !== 'string' || !types.includes(event.type)) continue;
        const mark: Record<string, unknown> = { type: event.type };
        if ('runId' in event) mark.runId = event.runId;
        for (const field of ['parentRunId', 'agentId', 'callId', 'tool', 'level']) {
          const value = event[field];
          if (value !== undefined && value !== null) mark[field] = copied(value);
        }
        if (typeof event.message === 'string') mark.message = Array.from(event.message).slice(0, MARK_MESSAGE_CHARS).join('');
        marks.push(mark as unknown as RunMark);
      }
    }
    return marks;
  }

  async recentTurns(ownerId: string, since: string, limit: number): Promise<TurnLogEntry[]> {
    const from = new Date(since).getTime();
    const found = sorted(this.turnRows.filter((entry) => entry.ownerId === ownerId && entry.seq === 1 && entry.at.getTime() >= from), [(entry) => entry.at, -1]);
    return (limit === 0 ? found : found.slice(0, Math.abs(limit))).map((entry) => turnOut(copied(entry)));
  }

  async lastTurnLogSeq(turnId: string): Promise<number> {
    const [last] = sorted(this.turnRows.filter((entry) => entry.turnId === turnId), [(entry) => entry.seq, -1]);
    return last?.seq ?? 0;
  }

  async getRunTraces(ownerId: string, runId: string): Promise<StoredNodeTrace[]> {
    return sorted(this.runTraces.all().filter((trace) => trace.ownerId === ownerId && trace.runId === runId), [(trace) => trace.sequence, 1]);
  }

  async deleteProcedure(ownerId: string | undefined, id: string): Promise<void> {
    this.procedures.delete(procedureKey(ownerId, id));
  }

  async getEnginePersonas(ownerId?: string): Promise<EnginePersona[]> {
    return this.enginePersonas.all().filter((persona) => sharedOr(ownerId, persona));
  }

  async getEngineTools(ownerId?: string): Promise<EngineTool[]> {
    return this.engineTools.all().filter((tool) => sharedOr(ownerId, tool));
  }

  async saveEngineTool(tool: EngineTool): Promise<void> {
    this.engineTools.put(`${tool.ownerId ?? 'builtin'}:${tool.name}`, tool);
  }

  async deleteEngineTool(ownerId: string | undefined, name: string): Promise<void> {
    this.engineTools.delete(`${ownerId ?? 'builtin'}:${name}`);
  }

  async saveEnginePersona(persona: EnginePersona): Promise<void> {
    this.enginePersonas.put(`${persona.ownerId ?? 'builtin'}:${persona.slug}`, persona);
  }

  async deleteEnginePersona(ownerId: string | undefined, slug: string): Promise<void> {
    this.enginePersonas.delete(`${ownerId ?? 'builtin'}:${slug}`);
  }

  async getPublishedWorkspace(ownerId: string, treeId: string): Promise<PublishedWorkspace | undefined> {
    return this.publishedWorkspaces.get(`${ownerId}:${treeId}`);
  }

  async savePublishedWorkspace(workspace: PublishedWorkspace): Promise<void> {
    this.publishedWorkspaces.put(`${workspace.ownerId}:${workspace.treeId}`, workspace);
  }

  async getPublishedWorkspaces(ownerId: string): Promise<PublishedWorkspace[]> {
    return this.publishedWorkspaces.all().filter((workspace) => workspace.ownerId === ownerId);
  }

  async deletePublishedWorkspace(ownerId: string, treeId: string): Promise<void> {
    this.publishedWorkspaces.delete(`${ownerId}:${treeId}`);
  }

  async getMcpServers(ownerId: string): Promise<McpServerRecord[]> {
    return sorted(this.mcpServers.all().filter((server) => server.ownerId === ownerId), [(server) => server.name, 1]);
  }

  async saveMcpServer(server: McpServerRecord): Promise<void> {
    this.mcpServers.put(`${server.ownerId}:${server.id}`, server);
  }

  async deleteMcpServer(ownerId: string, id: string): Promise<void> {
    this.mcpServers.delete(`${ownerId}:${id}`);
  }

  async getWorkspaceDependencies(ownerId: string): Promise<WorkspaceDependency[]> {
    return sorted(this.workspaceDependencies.all().filter((dependency) => dependency.ownerId === ownerId), [(dependency) => dependency.name, 1]);
  }

  async saveWorkspaceDependency(dependency: WorkspaceDependency & { ownerId: string }): Promise<void> {
    this.workspaceDependencies.put(`${dependency.ownerId}:${dependency.name}`, dependency);
  }

  async deleteWorkspaceDependency(ownerId: string, name: string): Promise<void> {
    this.workspaceDependencies.delete(`${ownerId}:${name}`);
  }

  async getToolGrants(ownerId: string): Promise<ToolGrant[]> {
    const own = this.toolGrants.keyed().filter(([, grant]) => grant.ownerId === ownerId);
    return sorted(own, [([, grant]) => grant.grantedAt, 1], [([key]) => key, 1]).map(([, grant]) => grant);
  }

  async saveToolGrant(grant: ToolGrant & { ownerId: string }): Promise<void> {
    this.toolGrants.put(toolGrantKey(grant.ownerId, grant.agent, grant.tool, grant.kind), grant);
  }

  async deleteToolGrant(ownerId: string, agent: string, tool: string, kind?: GrantKind | undefined): Promise<void> {
    this.toolGrants.delete(toolGrantKey(ownerId, agent, tool, kind));
  }

  async deleteToolGrantsFor(ownerId: string | undefined, of: { agent?: string; tool?: string; kind?: GrantKind | undefined }): Promise<number> {
    return this.toolGrants.deleteWhere((grant) =>
      (ownerId === undefined || grant.ownerId === ownerId)
      && (!of.agent || grant.agent === of.agent)
      && (!of.tool || grant.tool === of.tool)
      && kindMatches(of.kind, grant));
  }
}
