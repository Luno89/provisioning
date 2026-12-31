import { exceedsCeiling, type ToolContract, type ToolEffect, type ToolHandler, type ToolOutcome, type WithheldTool } from '@koala/engine-core';
import { canonicalJson } from '@koala/engine-core/canonical';
import type { McpTool } from '../../engine/index.js';
import { contractFor, qualify } from '../../engine/lib/mcp-tools.js';
import { serverAsCopied, type CopiedServers } from '../../engine/lib/run-copy.js';
import { offers, runsFingerprint, serverPath, serverState, servesProject, toolAnnotations, usable, type McpServerRecord, type ServerRuns } from '../../engine/lib/mcp-servers.js';
import { answersCollaborator } from '../../engine/lib/tool-access.js';
import type { Principal } from '../../platform/index.js';
import type { EnvironmentHandleRef, RunTicket } from '../temporal/contracts.js';
import type { WorkspaceServers } from './workspace-servers.js';

export interface HostedServers {
  call(ownerId: string, runs: Extract<ServerRuns, { where: 'hosted' }>, tool: string, args: Record<string, unknown>, signal?: AbortSignal | undefined): Promise<{ text: string; isError: boolean }>;
}

export interface ServerToolDeps {
  catalogue(ownerId: string): Promise<readonly McpServerRecord[]>;
  enabled(ownerId: string, conversationId: string): Promise<readonly string[]>;
  hosted: HostedServers;
  workspace?: WorkspaceServers | undefined;
}

export interface ServerToolRequest {
  principal: Principal;
  ticket: RunTicket;
  environment?: EnvironmentHandleRef | undefined;
  held: readonly string[];
  ceiling?: ToolEffect | undefined;
  copied?: CopiedServers | undefined;
}

export interface OfferedServerTools {
  tools: ToolContract[];
  withheld: WithheldTool[];
  handlers: Record<string, ToolHandler>;
}

export interface ServerTools {
  forRun(request: ServerToolRequest): Promise<OfferedServerTools>;
}

export function notUsableWhy(server: McpServerRecord): string {
  const state = serverState(server);
  if (state.state === 'capturing') return 'it is being captured; its tools are offered once that finishes';
  if (state.state === 'failed') return `its last capture failed, so it is offered to no one: ${state.why}`;
  if (state.state === 'stale') return 'how it runs changed since it was captured, so it has to be captured again before it is offered';
  return 'it has not been captured yet, so nothing knows which tools it serves';
}

function contractOf(server: McpServerRecord, tool: McpTool): ToolContract {
  const said = server.tools?.[tool.name];
  const annotations = toolAnnotations(server, tool);
  const { description, ...contract } = contractFor(server.name, { ...tool, ...(annotations ? { annotations } : {}) });
  return {
    ...contract,
    description: tool.description?.trim() || `The ${tool.name} tool.`,
    binding: server.runs.where === 'workspace' ? 'environment' : 'network',
    ...(said?.note?.trim() ? { usageGuidance: said.note.trim() } : {}),
    servedBy: {
      server: server.name,
      where: server.runs.where,
      ...(server.summary ? { summary: server.summary } : {}),
      ...(server.captured?.instructions ? { instructions: server.captured.instructions } : {}),
      ...(server.notes ? { notes: server.notes } : {}),
      ...(server.dependsOn ? { dependsOn: server.dependsOn } : {}),
    },
  };
}

function serverChangedWhy(server: McpServerRecord, copied: CopiedServers, held: readonly string[]): string | undefined {
  if (!held.includes(server.name) && !copied.enabled.includes(server.name)) return 'it was switched on in this conversation after this run started; the next run has it';
  const was = copied.servers.get(server.name);
  if (!was) return 'it could not be used when this run started; the next run has it';
  if (was.fingerprint !== runsFingerprint(server.runs)) return `how ${server.name} runs changed after this run started, so this run no longer calls it; the next run does`;
  return undefined;
}

const takenBy = (tool: McpTool): string => canonicalJson(tool.inputSchema ?? { type: 'object', properties: {} });

function toolChangedWhy(server: McpServerRecord, tool: McpTool, now: McpTool): string | undefined {
  if (!offers(server, tool.name)) return `it was taken off what ${server.name} offers after this run started`;
  if (takenBy(tool) !== takenBy(now)) return 'what it takes changed after this run started; the next run is told the new way';
  return undefined;
}

const strictness = (contract: ToolContract): number => (contract.effect === 'read' ? 0 : contract.destructive ? 2 : 1);

const asStrictAs = (told: ToolContract, now: ToolContract): ToolContract =>
  (strictness(now) > strictness(told) ? { ...told, effect: now.effect, destructive: now.destructive } : told);

export function createServerTools(deps: ServerToolDeps): ServerTools {
  return {
    async forRun({ principal, ticket, environment, held, ceiling, copied }) {
      const onlyProject = answersCollaborator(principal, ticket.ownerId) ? ticket.projectId : undefined;
      const enabled = ticket.conversationId ? await deps.enabled(ticket.ownerId, ticket.conversationId) : [];
      const wanted = [...new Set([...held, ...enabled])];
      if (wanted.length === 0) return { tools: [], withheld: [], handlers: {} };

      const catalogue = await deps.catalogue(ticket.ownerId);
      const tools: ToolContract[] = [];
      const withheld: WithheldTool[] = [];
      const handlers: Record<string, ToolHandler> = {};

      for (const name of wanted) {
        const server = catalogue.find((entry) => entry.name === name);
        if (!server) {
          withheld.push({ name, why: 'there is no MCP server by that name in the catalogue' });
          continue;
        }
        if (!usable(server)) {
          withheld.push({ name, why: notUsableWhy(server) });
          continue;
        }
        if (answersCollaborator(principal, ticket.ownerId) && (!onlyProject || !servesProject(server, onlyProject))) {
          withheld.push({ name, why: 'it is not attached to the project the collaborator who asked is on' });
          continue;
        }
        if (server.runs.where === 'workspace' && (!environment || environment.spec.kind !== 'sandbox' || !deps.workspace)) {
          withheld.push({ name, why: 'it runs in a workspace, and this run has none' });
          continue;
        }
        const sinceStart = copied && serverChangedWhy(server, copied, held);
        if (sinceStart) {
          withheld.push({ name, why: sinceStart });
          continue;
        }
        const was = copied?.servers.get(name);
        const told = was ? serverAsCopied(server, was) : server;
        for (const tool of told.captured!.tools.filter((entry) => offers(told, entry.name))) {
          const now = server.captured!.tools.find((entry) => entry.name === tool.name);
          if (!now) {
            withheld.push({ name: qualify(name, tool.name), why: `${name} no longer serves it` });
            continue;
          }
          const changed = toolChangedWhy(server, tool, now);
          if (changed) {
            withheld.push({ name: qualify(name, tool.name), why: changed });
            continue;
          }
          const contract = asStrictAs(contractOf(told, tool), contractOf(server, now));
          if (exceedsCeiling(contract, ceiling)) {
            withheld.push({ name: contract.name, why: 'this agent may not do what that tool does' });
            continue;
          }
          tools.push(contract);
          handlers[contract.name] = async ({ parsed, signal }): Promise<ToolOutcome> => {
            if (server.runs.where === 'workspace') {
              const runs = server.runs;
              return deps.workspace!.call({ ticket, environment, server: { name: server.name, start: runs.start, port: runs.port, path: serverPath(runs) }, tool: tool.name, args: parsed, signal });
            }
            const out = await deps.hosted.call(ticket.ownerId, server.runs, tool.name, parsed, signal);
            return { ok: !out.isError, digest: out.text, content: out.text };
          };
        }
      }
      return { tools, withheld, handlers };
    },
  };
}

