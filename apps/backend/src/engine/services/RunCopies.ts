import { ignore } from '@koala/engine-core/failures';
import { canonicalJson } from '@koala/engine-core/canonical';
import type { ToolContract } from '@koala/engine-core';
import type { Persona } from '@koala/agent-engine';
import type { GroupDefinition, Procedure } from '@koala/agent-engine/procedure';
import { builtToolShapes } from '../../extensions/seeds.js';
import { EXTERNAL_CHAT_PROCEDURE, EXTERNAL_TASK_PROCEDURE } from '../../machines/index.js';
import { contentNameOf } from '../../platform/index.js';
import { agentContents, procedureContents, type ContentKind, type DefinitionKind, type KeptContents } from '../lib/definition-versions.js';
import { usable } from '../lib/mcp-servers.js';
import { HANDOVER_TOOL } from '../lib/run-grants.js';
import { agentsWithin, serverContents, withGroupsUsed, type CopiedAccount, type CopiedAgent, type CopyOfRun, type RunCopy } from '../lib/run-copy.js';
import type { EngineStore } from '../store.js';

export type RunCopyStore = Pick<EngineStore, 'keepAllDefinitionContents' | 'getDefinitionContents' | 'getDefinitionVersions' | 'getDefinitionContentsNamed' | 'getMcpServers' | 'getConversation' | 'saveCopyOfRun' | 'getCopyOfRun'>;

export interface CopiedFrom {
  agents(ownerId: string): Promise<Persona[]>;
  procedures(ownerId: string): Promise<Procedure[]>;
  tools(ownerId: string): Promise<ToolContract[]>;
  shelf(ownerId: string): Promise<GroupDefinition[]>;
  accountDefault(ownerId: string): Promise<CopiedAccount | undefined>;
}

export interface TakeCopy {
  ownerId: string;
  registry: CopiedFrom;
  runnable: { agent: Persona; procedure: Procedure; asSaved: Procedure };
  conversationId?: string | undefined;
  treeModel?: ((agentSlug: string) => Promise<{ modelId?: string | undefined } | undefined>) | undefined;
}

export interface RunContentNames {
  procedure: string;
  agent: string;
}

export interface TakenCopy {
  copy: string;
  contentNames: RunContentNames;
  procedure: Procedure;
}

export interface UsedVersion {
  id: string;
  name: string;
  number?: number | undefined;
}

export interface UsedByRun {
  procedure?: UsedVersion | undefined;
  agent?: UsedVersion | undefined;
  agents: UsedVersion[];
  tools: UsedVersion[];
  servers: UsedVersion[];
}

export interface RunCopies {
  take(request: TakeCopy): Promise<TakenCopy>;
  used(ownerId: string, copy: string, run: { agentSlug: string; procedureId: string }): Promise<UsedByRun | undefined>;
  keepForRun(run: CopyOfRun): Promise<void>;
  usedByRun(ownerId: string, runId: string): Promise<UsedByRun | undefined>;
  procedureOfRun(ownerId: string, runId: string): Promise<Procedure | undefined>;
}

export interface RunCopyOptions {
  models: { route(ownerId: string, modelId?: string | null, endpointId?: string | null): Promise<{ provider: { id: string } }> };
  built?: (() => ReadonlyMap<string, string>) | undefined;
}

const byId = (one: UsedVersion, other: UsedVersion): number => one.id.localeCompare(other.id);

export function runCopiesFor(store: RunCopyStore, options: RunCopyOptions): RunCopies {
  const built = options.built ?? builtToolShapes;

  const chooser = (ownerId: string) => {
    const chosen = new Map<string | undefined, Promise<string | undefined>>();
    return (agent: Persona): Promise<string | undefined> => {
      const endpointId = agent.model?.endpointId ?? undefined;
      const known = chosen.get(endpointId);
      if (known) return known;
      const asked = options.models.route(ownerId, undefined, endpointId)
        .then((routed) => routed.provider.id, ignore('an agent no model can be chosen for is told why at the step that asks a model, and one that asks none never needs it'));
      chosen.set(endpointId, asked);
      return asked;
    };
  };

  const numbered = async (ownerId: string, kind: DefinitionKind, id: string, held: { name: string; version: string }): Promise<UsedVersion> => {
    const same = (await store.getDefinitionVersions(ownerId, kind, id)).filter((version) => version.name === held.name);
    const version = same.find((one) => String(one.number) === held.version) ?? same[0];
    return { id, name: held.name, ...(version ? { number: version.number } : {}) };
  };

  const opened = async (ownerId: string, copy: string): Promise<RunCopy | undefined> => {
    const kept = await store.getDefinitionContents(ownerId, copy);
    return kept?.kind === 'run' ? JSON.parse(kept.contents) as RunCopy : undefined;
  };

  const copies: RunCopies = {
    async take({ ownerId, registry, runnable, conversationId, treeModel }) {
      const [everyone, saved, catalogue, shelf, account, servers, conversation] = await Promise.all([
        registry.agents(ownerId),
        registry.procedures(ownerId),
        registry.tools(ownerId),
        registry.shelf(ownerId),
        registry.accountDefault(ownerId),
        store.getMcpServers(ownerId),
        conversationId ? store.getConversation(ownerId, conversationId) : undefined,
      ]);
      const kept: KeptContents[] = [];
      const keep = (kind: ContentKind, contents: unknown): string => {
        const name = contentNameOf(contents);
        kept.push({ ownerId, kind, name, contents: canonicalJson(contents) });
        return name;
      };

      const agents = agentsWithin(runnable.agent, new Map(everyone.map((agent) => [agent.slug, agent])));
      const modelFor = chooser(ownerId);
      const copiedAgents = await Promise.all(agents.map(async (agent): Promise<[string, CopiedAgent]> => {
        const [modelId, tree] = await Promise.all([modelFor(agent), treeModel?.(agent.slug)]);
        return [agent.slug, { name: keep('agent', agentContents(agent)), version: agent.version, ...(modelId ? { modelId } : {}), ...(tree ? { tree } : {}) }];
      }));

      const wanted = new Set([...agents.map((agent) => agent.procedure), EXTERNAL_CHAT_PROCEDURE, EXTERNAL_TASK_PROCEDURE]);
      const procedures = new Map(saved.filter((procedure) => wanted.has(procedure.id)).map((procedure) => [procedure.id, procedure]));
      procedures.set(runnable.asSaved.id, runnable.asSaved);
      const groups = new Map([...procedures.values()].flatMap((procedure) => withGroupsUsed(procedure, shelf).groups.slice(procedure.groups.length)).map((group) => [group.id, group]));

      const shapes = built();
      const held = new Set([...agents.flatMap((agent) => agent.tools), HANDOVER_TOOL]);
      const tools = catalogue.filter((tool) => held.has(tool.name));

      const enabled = [...(conversation?.mcpServers ?? [])];
      const reached = new Set([...agents.flatMap((agent) => agent.servers ?? []), ...enabled]);

      const run: RunCopy = {
        agents: Object.fromEntries(copiedAgents),
        procedures: Object.fromEntries([...procedures].map(([id, procedure]) => [id, { name: keep('procedure', procedureContents(procedure)), version: procedure.version }])),
        groups: Object.fromEntries([...groups].map(([id, group]) => [id, keep('group', group)])),
        tools: Object.fromEntries(tools.map((tool) => [tool.name, { name: keep('tool', tool), ...(shapes.has(tool.name) ? { built: shapes.get(tool.name)! } : {}) }])),
        servers: Object.fromEntries(servers.filter((server) => reached.has(server.name) && usable(server)).map((server) => [server.name, keep('server', serverContents(server))])),
        enabled,
        ...(account ? { account } : {}),
      };
      const copy = keep('run', run);
      await store.keepAllDefinitionContents([...new Map(kept.map((one) => [one.name, one])).values()]);
      return {
        copy,
        contentNames: { procedure: run.procedures[runnable.asSaved.id]!.name, agent: run.agents[runnable.agent.slug]!.name },
        procedure: withGroupsUsed(runnable.procedure, shelf),
      };
    },

    keepForRun: (run) => store.saveCopyOfRun(run),

    async used(ownerId, copy, { agentSlug, procedureId }) {
      const run = await opened(ownerId, copy);
      if (!run) return undefined;
      const agents = await Promise.all(Object.entries(run.agents).map(([slug, held]) => numbered(ownerId, 'agent', slug, held)));
      const procedure = run.procedures[procedureId];
      return {
        procedure: procedure && await numbered(ownerId, 'procedure', procedureId, procedure),
        agent: agents.find((agent) => agent.id === agentSlug),
        agents: agents.filter((agent) => agent.id !== agentSlug).sort(byId),
        tools: Object.entries(run.tools).map(([id, tool]) => ({ id, name: tool.name })).sort(byId),
        servers: Object.entries(run.servers).map(([id, name]) => ({ id, name })).sort(byId),
      };
    },

    async usedByRun(ownerId, runId) {
      const kept = await store.getCopyOfRun(ownerId, runId);
      return kept && copies.used(ownerId, kept.copy, kept);
    },

    async procedureOfRun(ownerId, runId) {
      const kept = await store.getCopyOfRun(ownerId, runId);
      const run = kept && await opened(ownerId, kept.copy);
      const held = run?.procedures[kept!.procedureId];
      if (!run || !held) return undefined;
      const groups = Object.values(run.groups);
      const contents = new Map((await store.getDefinitionContentsNamed(ownerId, [held.name, ...groups])).map((one) => [one.name, one.contents]));
      const read = <T>(name: string): T => {
        const found = contents.get(name);
        if (found === undefined) throw new Error(`the copy run ${runId} took has lost its contents ${name.slice(0, 12)}`);
        return JSON.parse(found) as T;
      };
      return withGroupsUsed({ ...read<Omit<Procedure, 'version'>>(held.name), version: held.version }, groups.map((name) => read<GroupDefinition>(name)));
    },
  };
  return copies;
}
