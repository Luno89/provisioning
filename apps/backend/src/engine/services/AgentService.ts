import { accessOf, grantProblem } from '../lib/tool-access.js';
import { isMcpToolName } from '../lib/mcp-tools.js';
import { contentNameOf, type Principal } from '../../platform/index.js';
import { capabilitiesOf, effectiveTools, type ToolContract } from '@koala/engine-core';
import {
  environmentFor,
  isFork,
  LANGUAGE_IDS,
  planFor,
  visibleAgents,
  type Persona,
  type SourcedTool,
  type ToolDefinition,
  type ImageContent,
  type ImagePlan,
  type WorkspaceDependency,
} from '@koala/agent-engine';
import type { AgentDirectory, GrantMeta } from '../../engine-host/registries/agent-directory.js';
import { agentContents } from '../lib/definition-versions.js';
import type { Comparison, DefinitionRef, DeletedDefinition, MovedOn, OpenedVersion, SaveFrom, VersionView } from './DefinitionVersions.js';
import { missingGrants, QUIET_MINUTES, REPLY_CEILING, settingsProblems, whatChanged, type GroupDefinition, type Procedure } from '@koala/agent-engine/procedure';
import type { ImageStanding } from '../../engine-host/sandboxes/image-builder.js';
import { platformGroups } from '../../extensions/installed.js';
import { usesNode } from '../lib/procedure-reach.js';
import { agentUsage, type AgentUsage } from '../lib/agent-usage.js';
import { planWorkspace } from '../../extensions/workspace-bases.js';
import type { McpServerRecord } from '../lib/mcp-servers.js';

export interface EditableAgent extends Persona {
  contentName: string;
  mine: boolean;
  recallsMemories: boolean;
  usedBy: AgentUsage[];
  toolSources: SourcedTool[];
  serverSources: SourcedTool[];
  handOffSources: SourcedTool[];
  image?: AgentImage | undefined;
}

export interface AgentImage extends ImageStanding {
  base?: string | undefined;
  contents?: ImageContent[] | undefined;
}

const withContents = (standing: ImageStanding, plan: ImagePlan): AgentImage => ({ ...standing, base: plan.base, contents: plan.contents ?? [] });

export interface AgentServiceOptions {
  agents: AgentDirectory;
  tools(ownerId: string): Promise<ToolDefinition[]>;
  procedures(ownerId: string): Promise<readonly Procedure[]>;
  published?: ((ownerId: string) => Promise<readonly GroupDefinition[]>) | undefined;
  servers?: ((ownerId: string) => Promise<readonly McpServerRecord[]>) | undefined;
  dependencies?: ((ownerId: string) => Promise<readonly WorkspaceDependency[]>) | undefined;
  images?: {
    start(plan: NonNullable<ReturnType<typeof planFor>>): Promise<ImageStanding>;
    standing(plan: NonNullable<ReturnType<typeof planFor>>): Promise<ImageStanding>;
  } | undefined;
  treeTypes?: ((ownerId: string) => Promise<readonly { id: string; label: string; agent?: string | undefined }[]>) | undefined;
}

export type SaveAgentOutcome =
  | { saved: true; agent: EditableAgent; unchanged?: true }
  | { saved: false; problems: string[]; movedOn?: MovedOn | undefined };

export type SavePromptOutcome =
  | { saved: true }
  | { saved: false; problems: string[]; stale?: true };

const SLUG = /^[a-z][a-z0-9-]*$/;
const refOf = (ownerId: string, id: string): DefinitionRef => ({ ownerId, kind: 'agent', id });

export function agentProblems(
  value: unknown,
  known: {
    tools: readonly ToolDefinition[];
    procedures: readonly Procedure[];
    agents: ReadonlySet<string>;
    personas?: readonly Persona[] | undefined;
    servers?: readonly string[] | undefined;
    groups?: readonly GroupDefinition[] | undefined;
  },
): string[] {
  if (typeof value !== 'object' || value === null) return ['an agent has to be an object'];
  const agent = value as Partial<Persona>;
  const problems: string[] = [];
  const toolNames = new Set(known.tools.map((tool) => tool.name));

  if (typeof agent.slug !== 'string' || !SLUG.test(agent.slug)) problems.push('the slug has to be lower-case words joined by dashes');
  if (typeof agent.name !== 'string' || !agent.name.trim()) problems.push('the agent needs a name');
  if (typeof agent.description !== 'string' || !agent.description.trim()) problems.push('the agent has to say what it is for');
  if (typeof agent.prompt !== 'string' || !agent.prompt.trim()) problems.push('the agent needs a prompt');

  const runs = known.procedures.find((procedure) => procedure.id === agent.procedure);
  if (typeof agent.procedure !== 'string' || !agent.procedure.trim()) problems.push('the agent has to name the procedure it runs');
  else if (!runs) problems.push(`there is no procedure called "${agent.procedure}"`);

  try {
    for (const missing of missingGrants(runs, { tools: agent.tools, agents: agent.agents }, [...platformGroups(), ...(known.groups ?? [])])) {
      problems.push(
        `${agent.procedure} needs it to have ${missing.kind === 'agent' ? 'the agent' : 'the tool'} `
        + `"${missing.name}" — ${missing.why}`,
      );
    }
  } catch (error) {
    problems.push(`its procedure ${agent.procedure} cannot be read: ${(error as Error).message}`);
  }

  const EFFECTS = ['read', 'propose', 'write'];
  if (agent.concludeAfterMinutes !== undefined && settingsProblems(QUIET_MINUTES, agent.concludeAfterMinutes).length > 0) {
    problems.push('a conversation concludes after a whole number of quiet minutes greater than zero; leave it blank for the default');
  }
  if (agent.maxEffect !== undefined && !EFFECTS.includes(agent.maxEffect)) {
    problems.push(`"${String(agent.maxEffect)}" is not a limit — an agent may be limited to read, propose or write`);
  }
  for (const tool of agent.tools ?? []) {
    const definition = known.tools.find((candidate) => candidate.name === tool);
    if (!toolNames.has(tool)) problems.push(`it is granted "${tool}", which is not a tool`);
    else if (agent.maxEffect && definition && EFFECTS.indexOf(definition.effect) > EFFECTS.indexOf(agent.maxEffect)) {
      problems.push(`it is granted "${tool}", which can ${definition.effect === 'write' ? 'change things' : 'propose changes'}, but the agent is limited to ${agent.maxEffect === 'read' ? 'reading' : 'proposing'}`);
    }
  }
  for (const delegate of agent.agents ?? []) {
    if (!known.agents.has(delegate)) problems.push(`it may hand work to "${delegate}", which is not an agent`);
  }
  if ((agent.agents ?? []).includes(agent.slug as string)) problems.push('an agent cannot hand work to itself');
  if (agent.servers !== undefined && (!Array.isArray(agent.servers) || agent.servers.some((name) => typeof name !== 'string'))) {
    problems.push('the MCP servers it holds have to be a list of names');
  } else {
    for (const server of agent.servers ?? []) {
      if (!(known.servers ?? []).includes(server)) problems.push(`it holds "${server}", which is not one of your MCP servers`);
    }
  }

  for (const language of agent.environment?.languages ?? []) {
    if (!LANGUAGE_IDS.includes(language)) {
      problems.push(`"${language}" is not a language a workspace can ask for — it can ask for ${LANGUAGE_IDS.join(', ')}`);
    }
  }

  if (agent.model?.replyCeiling !== undefined && settingsProblems(REPLY_CEILING, agent.model.replyCeiling).length > 0) {
    problems.push(`the reply ceiling has to be a whole number of at least ${REPLY_CEILING.minimum} tokens`);
  }

  if (problems.length === 0) {
    const whole = agent as Persona;
    const bySlug = new Map((known.personas ?? []).map((persona) => [persona.slug, persona]));
    const reachable: Persona[] = [];
    const queue = [...(whole.agents ?? [])];
    while (queue.length > 0) {
      const slug = queue.shift()!;
      const found = bySlug.get(slug);
      if (!found || slug === whole.slug || reachable.includes(found)) continue;
      reachable.push(found);
      queue.push(...(found.agents ?? []));
    }
    const shared = reachable.map(environmentFor).find((spec) => spec.kind === 'sandbox');
    const own = environmentFor(whole);
    const capabilities = capabilitiesOf(own.kind === 'none' && shared ? shared : own);
    const granted = known.tools.filter((tool) => (whole.tools ?? []).includes(tool.name));
    const { withheld } = effectiveTools({
      granted: whole.tools ?? [],
      catalogue: granted as unknown as ToolContract[],
      capabilities,
    });

    for (const held of withheld) {
      problems.push(`it is granted "${held.name}", which cannot run in the workspace it asks for — ${held.why}`);
    }
  }

  return problems;
}

function recallsMemories(agent: Persona, procedures: readonly Procedure[]): boolean {
  const procedure = procedures.find((candidate) => candidate.id === agent.procedure);
  return procedure ? usesNode(procedure, 'recall-memory', platformGroups()) : false;
}

export class AgentService {
  private readonly options: AgentServiceOptions;

  constructor(options: AgentServiceOptions) {
    this.options = options;
  }

  private async all(ownerId: string): Promise<{ agents: Persona[]; sources: Record<string, SourcedTool[]>; serverSources: Record<string, SourcedTool[]>; handOffSources: Record<string, SourcedTool[]> }> {
    const { agents, sources, serverSources, handOffSources } = await this.options.agents.sourced(ownerId, { withHidden: true });
    return { agents: visibleAgents(agents, ownerId), sources, serverSources, handOffSources };
  }

  private servers(ownerId: string): Promise<readonly McpServerRecord[]> {
    return this.options.servers?.(ownerId) ?? Promise.resolve([]);
  }

  private async planned(ownerId: string, agent: Persona, tools: readonly ToolDefinition[], servers: readonly McpServerRecord[]): Promise<ImagePlan | ImageStanding | undefined> {
    try {
      return planWorkspace(agent, tools, servers, undefined, this.options.dependencies ? await this.options.dependencies(ownerId) : undefined);
    } catch (err) {
      return { state: 'failed', reference: '', detail: (err as Error).message };
    }
  }

  private async started(ownerId: string, agent: Persona, tools: readonly ToolDefinition[], servers: readonly McpServerRecord[]): Promise<AgentImage | undefined> {
    const plan = await this.planned(ownerId, agent, tools, servers);
    if (!plan || 'state' in plan) return plan;
    if (!this.options.images) return undefined;
    const standing = await this.options.images.start(plan).catch((err: Error) => ({ state: 'failed' as const, reference: '', detail: err.message }));
    return withContents(standing, plan);
  }

  async grantable(ownerId: string): Promise<{ name: string; summary: string; binding: string; effect: ToolDefinition['effect']; needs: string[] }[]> {
    return (await this.options.tools(ownerId))
      .map((tool) => ({
        name: tool.name,
        summary: tool.summary,
        binding: tool.binding,
        effect: tool.effect,
        needs: Object.entries(tool.requires ?? {}).filter(([, wanted]) => wanted === true).map(([need]) => need),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async list(ownerId: string): Promise<EditableAgent[]> {
    const [{ agents, sources, serverSources, handOffSources }, tools, procedures, treeTypes, servers] = await Promise.all([
      this.all(ownerId), this.options.tools(ownerId), this.options.procedures(ownerId), this.options.treeTypes?.(ownerId) ?? [], this.servers(ownerId),
    ]);
    const usage = agentUsage({ agents, procedures, treeTypes, groups: platformGroups() });
    return Promise.all(agents
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map(async (agent) => ({ ...agent, contentName: contentNameOf(agentContents(agent)), mine: isFork(agent), recallsMemories: recallsMemories(agent, procedures), usedBy: usage.get(agent.slug) ?? [], toolSources: sources[agent.slug] ?? [], serverSources: serverSources[agent.slug] ?? [], handOffSources: handOffSources[agent.slug] ?? [], ...(await this.imageOf(ownerId, agent, tools, servers)) })));
  }

  async get(ownerId: string, slug: string): Promise<EditableAgent | undefined> {
    return (await this.list(ownerId)).find((agent) => agent.slug === slug);
  }

  private async imageOf(ownerId: string, agent: Persona, tools: readonly ToolDefinition[], servers: readonly McpServerRecord[]): Promise<{ image?: AgentImage }> {
    const plan = await this.planned(ownerId, agent, tools, servers);
    if (plan && 'state' in plan) return { image: plan };
    if (!plan || !this.options.images) return {};

    const image = await this.options.images.standing(plan).catch((err: Error) => ({
      state: 'failed' as const,
      reference: '',
      detail: err.message,
    }));

    return { image: withContents(image, plan) };
  }

  async image(ownerId: string, slug: string): Promise<AgentImage | undefined> {
    return (await this.get(ownerId, slug))?.image;
  }

  async holdServer(ownerId: string, slug: string, server: string, meta?: GrantMeta): Promise<ImageStanding | undefined> {
    const { agents } = await this.all(ownerId);
    const agent = agents.find((one) => one.slug === slug);
    if (!agent) throw new Error(`there is no agent called ${slug}`);
    if (!(agent.servers ?? []).includes(server)) await this.options.agents.setServers(ownerId, slug, [...(agent.servers ?? []), server], meta);
    const [tools, servers, { agents: after }] = await Promise.all([this.options.tools(ownerId), this.servers(ownerId), this.all(ownerId)]);
    return this.started(ownerId, after.find((one) => one.slug === slug) ?? agent, tools, servers);
  }

  async save(ownerId: string, input: unknown, how: SaveFrom, granter?: Principal | undefined): Promise<SaveAgentOutcome> {
    const [tools, procedures, { agents }, servers, groups] = await Promise.all([
      this.options.tools(ownerId),
      this.options.procedures(ownerId),
      this.all(ownerId),
      this.servers(ownerId),
      this.options.published?.(ownerId) ?? [],
    ]);

    const problems = agentProblems(input, {
      tools,
      procedures,
      agents: new Set(agents.map((agent) => agent.slug)),
      personas: agents,
      servers: servers.map((server) => server.name),
      groups,
    });
    if (problems.length > 0) return { saved: false, problems };
    const wanted: Persona = { ...(input as Persona), ownerId, tools: (input as Persona).tools ?? [] };
    if (granter) {
      const refused = wanted.tools.flatMap((name) => {
        const problem = grantProblem(name, accessOf(name, tools.find((tool) => tool.name === name), isMcpToolName(name)), granter, ownerId);
        return problem ? [problem] : [];
      });
      if (refused.length > 0) return { saved: false, problems: refused };
    }

    const kept = await this.options.agents.save(ownerId, wanted, how);
    if (!kept.kept) return { saved: false, problems: [], movedOn: kept.movedOn };
    const saved = await this.all(ownerId);
    const agent = saved.agents.find((one) => one.slug === wanted.slug) ?? wanted;

    const image = await this.started(ownerId, agent, tools, servers);

    const treeTypes = await this.options.treeTypes?.(ownerId) ?? [];
    const usage = agentUsage({ agents: [...agents.filter((one) => one.slug !== agent.slug), agent], procedures, treeTypes, groups: platformGroups() });
    return { saved: true, ...(kept.unchanged ? { unchanged: true } : {}), agent: { ...agent, contentName: contentNameOf(agentContents(agent)), mine: isFork(agent), recallsMemories: recallsMemories(agent, procedures), usedBy: usage.get(agent.slug) ?? [], toolSources: saved.sources[agent.slug] ?? [], serverSources: saved.serverSources[agent.slug] ?? [], handOffSources: saved.handOffSources[agent.slug] ?? [], ...(image ? { image } : {}) } };
  }

  async savePrompt(ownerId: string, slug: string, prompt: string, from: string): Promise<SavePromptOutcome> {
    const current = await this.get(ownerId, slug);
    if (!current) return { saved: false, problems: [`there is no agent called "${slug}"`] };
    if (current.prompt !== from) {
      const changed = whatChanged('agent', agentContents({ ...current, prompt: from }), agentContents(current)).join(', ');
      return { saved: false, stale: true, problems: [`The prompt of ${slug} changed since this was proposed, and version ${current.version} is the newest (${changed}). Nothing was saved: dismiss this and ask for a new proposal, or edit the agent yourself.`] };
    }
    const saved = await this.save(ownerId, { ...current, prompt }, { by: { kind: 'person', id: ownerId }, from: current.contentName });
    if (saved.saved) return { saved: true };
    return saved.movedOn ? { saved: false, stale: true, problems: [saved.movedOn.error] } : { saved: false, problems: saved.problems };
  }

  remove(ownerId: string, slug: string): Promise<boolean> {
    return this.options.agents.remove(ownerId, slug);
  }

  versions(ownerId: string, slug: string): Promise<VersionView[]> {
    return this.options.agents.versions().list(refOf(ownerId, slug));
  }

  version(ownerId: string, slug: string, which: string): Promise<OpenedVersion | undefined> {
    return this.options.agents.versions().open(refOf(ownerId, slug), which);
  }

  compare(ownerId: string, slug: string, before: string, after: string): Promise<Comparison | undefined> {
    return this.options.agents.versions().compare(refOf(ownerId, slug), before, after);
  }

  async deleted(ownerId: string): Promise<DeletedDefinition[]> {
    const { agents } = await this.all(ownerId);
    return this.options.agents.versions().deleted(ownerId, 'agent', new Set(agents.map((agent) => agent.slug)));
  }

  async restore(ownerId: string, slug: string, which: string, how: SaveFrom, granter?: Principal | undefined): Promise<SaveAgentOutcome | undefined> {
    const old = await this.version(ownerId, slug, which);
    if (!old) return undefined;
    return this.save(ownerId, old.contents, { ...how, ...(old.version ? { restores: old.version.number } : {}) }, granter);
  }
}
