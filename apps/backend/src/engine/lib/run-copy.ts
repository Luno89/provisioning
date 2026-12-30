import type { Persona } from '@koala/agent-engine';
import type { GroupDefinition, PlacedNode, Procedure } from '@koala/agent-engine/procedure';
import type { McpTool } from './mcp-client.js';
import { runsFingerprint, type McpServerRecord } from './mcp-servers.js';

export interface CopiedAccount {
  modelId?: string | null | undefined;
  overrides?: boolean | undefined;
}

export interface CopiedAgent {
  name: string;
  version: string;
  modelId?: string | undefined;
  tree?: { modelId?: string | undefined } | undefined;
}

export interface CopiedProcedure {
  name: string;
  version: string;
}

export interface CopiedTool {
  name: string;
  built?: string | undefined;
}

export interface RunCopy {
  agents: Record<string, CopiedAgent>;
  procedures: Record<string, CopiedProcedure>;
  groups: Record<string, string>;
  tools: Record<string, CopiedTool>;
  servers: Record<string, string>;
  enabled: string[];
  account?: CopiedAccount | undefined;
}

export interface CopyOfRun {
  runId: string;
  ownerId: string;
  copy: string;
  agentSlug: string;
  procedureId: string;
}

export interface CopiedServer {
  name: string;
  where: McpServerRecord['runs']['where'];
  fingerprint: string;
  summary?: string | undefined;
  offer?: string[] | undefined;
  omit?: string[] | undefined;
  notes?: string | undefined;
  dependsOn?: string | undefined;
  tools?: McpServerRecord['tools'];
  instructions?: string | undefined;
  captured: McpTool[];
}

export interface CopiedServers {
  servers: ReadonlyMap<string, CopiedServer>;
  enabled: readonly string[];
}

export function serverContents(server: McpServerRecord): CopiedServer {
  return {
    name: server.name,
    where: server.runs.where,
    fingerprint: runsFingerprint(server.runs),
    summary: server.summary,
    offer: server.offer,
    omit: server.omit,
    notes: server.notes,
    dependsOn: server.dependsOn,
    tools: server.tools,
    instructions: server.captured?.instructions,
    captured: server.captured?.tools ?? [],
  };
}

export const serverAsCopied = (server: McpServerRecord, was: CopiedServer): McpServerRecord => ({
  ...server,
  summary: was.summary,
  offer: was.offer,
  omit: was.omit,
  notes: was.notes,
  dependsOn: was.dependsOn,
  tools: was.tools,
  captured: { ...server.captured!, instructions: was.instructions, tools: was.captured },
});

const groupsIn = (nodes: readonly PlacedNode[]): string[] => nodes.flatMap((node) => (node.kind === 'group' && node.group ? [node.group] : []));

export function withGroupsUsed(procedure: Procedure, shelf: readonly GroupDefinition[]): Procedure {
  const known = new Map(shelf.map((group) => [group.id, group]));
  const held = new Set(procedure.groups.map((group) => group.id));
  const added: GroupDefinition[] = [];
  const wanted = [...groupsIn(procedure.nodes), ...procedure.groups.flatMap((group) => groupsIn(group.nodes))];
  for (let id = wanted.shift(); id !== undefined; id = wanted.shift()) {
    const group = known.get(id);
    if (!group || held.has(id)) continue;
    held.add(id);
    added.push(group);
    wanted.push(...groupsIn(group.nodes));
  }
  return added.length === 0 ? procedure : { ...procedure, groups: [...procedure.groups, ...added] };
}

export function agentsWithin(first: Persona, all: ReadonlyMap<string, Persona>): Persona[] {
  const reached = new Map([[first.slug, first]]);
  const queue = [first];
  for (let agent = queue.shift(); agent; agent = queue.shift()) {
    for (const slug of agent.agents ?? []) {
      const next = all.get(slug);
      if (!next || reached.has(slug)) continue;
      reached.set(slug, next);
      queue.push(next);
    }
  }
  return [...reached.values()];
}

const EFFECTS = ['read', 'propose', 'write'] as const;
const EGRESS = ['none', 'declared', 'request', 'auto'] as const;

const lower = <T extends string>(order: readonly T[], one: T, other: T): T => (order.indexOf(one) <= order.indexOf(other) ? one : other);

export function asCopied(was: Omit<Persona, 'version'>, version: string, now: Persona): Persona {
  const still = (then: readonly string[] | undefined, live: readonly string[] | undefined): string[] => (then ?? []).filter((name) => live?.includes(name));
  const { ownerId, needs, needsFrom } = now;
  return {
    ...was,
    version,
    ...(ownerId !== undefined ? { ownerId } : {}),
    ...(needs ? { needs } : {}),
    ...(needsFrom ? { needsFrom } : {}),
    tools: still(was.tools, now.tools),
    servers: still(was.servers, now.servers),
    agents: still(was.agents, now.agents),
    ...(was.maxEffect || now.maxEffect ? { maxEffect: lower(EFFECTS, was.maxEffect ?? 'write', now.maxEffect ?? 'write') } : {}),
    ...(was.egressMode || now.egressMode ? { egressMode: lower(EGRESS, was.egressMode ?? 'declared', now.egressMode ?? 'declared') } : {}),
  };
}
