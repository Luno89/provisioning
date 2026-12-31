import type { McpRequest } from '@koala/harness-types';
import type { Conversation, ConversationAdditions, ConversationPicks } from '../lib/conversations.js';
import { kindOfTool, offers, toolAnnotations, usable, type McpServerRecord, type McpToolKind } from '../lib/mcp-servers.js';

export interface McpStore {
  getConversation(ownerId: string, id: string): Promise<Conversation | undefined>;
  changeConversation(ownerId: string, id: string, picks: ConversationPicks & { updatedAt: string }): Promise<Conversation | undefined>;
  addToConversation(ownerId: string, id: string, added: ConversationAdditions, at: string): Promise<Conversation | undefined>;
  getMcpRequests(ownerId: string, conversationId?: string): Promise<McpRequest[]>;
  getMcpRequest(ownerId: string, id: string): Promise<McpRequest | undefined>;
  moveMcpRequest(from: readonly McpRequest['status'][], next: McpRequest): Promise<boolean>;
}

export interface McpServerSummary {
  name: string;
  tools: {
    name: string;
    description?: string | undefined;
    readOnly: boolean;
    kind: McpToolKind;
    declared: McpToolKind;
  }[];
}

export type McpDecision =
  | { ok: true; request?: McpRequest | undefined; conversation?: Conversation | undefined }
  | { ok: false; status: 400 | 404 | 409; error: string };

const ITS_CONVERSATION_GONE: McpDecision = { ok: false, status: 404, error: 'The conversation this was asked in no longer exists' };

const switchable = (server: McpServerRecord): boolean => server.runs.where === 'hosted' && usable(server);

export class McpService {
  constructor(private readonly deps: {
    store: McpStore;
    catalogue: (ownerId: string) => Promise<readonly McpServerRecord[]>;
    now?: () => string;
  }) {}

  private now(): string {
    return this.deps.now?.() ?? new Date().toISOString();
  }

  async servers(ownerId: string): Promise<McpServerSummary[]> {
    return (await this.deps.catalogue(ownerId)).filter(switchable).map((server) => ({
      name: server.name,
      tools: server.captured!.tools.filter((tool) => offers(server, tool.name)).map((tool) => {
        const kind = kindOfTool(toolAnnotations(server, tool));
        return {
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          readOnly: kind === 'read-only',
          kind,
          declared: kindOfTool(tool.annotations),
        };
      }),
    }));
  }

  async serverNames(ownerId: string): Promise<string[]> {
    return (await this.deps.catalogue(ownerId)).filter(switchable).map((server) => server.name);
  }

  requests(ownerId: string, conversationId?: string): Promise<McpRequest[]> {
    return this.deps.store.getMcpRequests(ownerId, conversationId);
  }

  async setConversationServers(ownerId: string, conversationId: string, names: unknown): Promise<McpDecision> {
    if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
      return { ok: false, status: 400, error: 'servers has to be a list of server names' };
    }
    const conversation = await this.deps.store.getConversation(ownerId, conversationId);
    if (!conversation) return { ok: false, status: 404, error: 'No such conversation' };
    const known = new Set(await this.serverNames(ownerId));
    const unknown = (names as string[]).filter((name) => !known.has(name));
    if (unknown.length > 0) return { ok: false, status: 400, error: `not one of your MCP servers: ${unknown.join(', ')}` };

    const saved = await this.deps.store.changeConversation(ownerId, conversationId, { mcpServers: [...new Set(names as string[])], updatedAt: this.now() });
    return saved ? { ok: true, conversation: saved } : { ok: false, status: 404, error: 'No such conversation' };
  }

  private async open(ownerId: string, id: string): Promise<{ opened: McpRequest } | McpDecision> {
    const request = await this.deps.store.getMcpRequest(ownerId, id);
    if (!request) return { ok: false, status: 404, error: 'Request not found' };
    if (request.status !== 'requested') return { ok: false, status: 409, error: `This request is already ${request.status}.` };
    return { opened: request };
  }

  async enable(ownerId: string, id: string): Promise<McpDecision> {
    const found = await this.open(ownerId, id);
    if (!('opened' in found)) return found;
    const request = found.opened;
    if (!(await this.deps.store.getConversation(ownerId, request.conversationId))) return ITS_CONVERSATION_GONE;
    if (!(await this.serverNames(ownerId)).includes(request.server)) {
      return { ok: false, status: 409, error: `${request.server} is no longer running` };
    }

    const stamp = this.now();
    const enabled: McpRequest = { ...request, status: 'enabled', updatedAt: stamp };
    const refused = await this.decide(ownerId, enabled);
    if (refused) return refused;
    const saved = await this.deps.store.addToConversation(ownerId, request.conversationId, { mcpServers: [request.server] }, stamp);
    return saved ? { ok: true, request: enabled, conversation: saved } : ITS_CONVERSATION_GONE;
  }

  async dismiss(ownerId: string, id: string): Promise<McpDecision> {
    const found = await this.open(ownerId, id);
    if (!('opened' in found)) return found;
    const dismissed: McpRequest = { ...found.opened, status: 'dismissed', updatedAt: this.now() };
    const refused = await this.decide(ownerId, dismissed);
    if (refused) return refused;
    return { ok: true, request: dismissed };
  }

  private async decide(ownerId: string, next: McpRequest): Promise<McpDecision | undefined> {
    if (await this.deps.store.moveMcpRequest(['requested'], next)) return undefined;
    const now = await this.open(ownerId, next.id);
    return 'opened' in now ? { ok: false, status: 409, error: 'This request was decided at the same moment; look again.' } : now;
  }
}
