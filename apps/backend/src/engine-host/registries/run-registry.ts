import { ApplicationFailure } from '@temporalio/common';
import type { AgentDefinition } from '@koala/agent-engine';
import type { GroupDefinition, Procedure } from '@koala/agent-engine/procedure';
import type { ToolContract } from '@koala/engine-core';
import type { EngineStore, KeptContents, RunContentNames } from '../../engine/index.js';
import { HANDOVER_TOOL } from '../../engine/lib/run-grants.js';
import { asCopied, withGroupsUsed, type CopiedServer, type CopiedServers, type RunCopy } from '../../engine/lib/run-copy.js';
import type { AccountDefault } from '../../machines/index.js';
import { builtToolShapes } from '../../extensions/seeds.js';
import type { AgentRegistry } from './registry.js';

export interface CopySource {
  contents: Pick<EngineStore, 'getDefinitionContentsNamed'>;
  built?: (() => ReadonlyMap<string, string>) | undefined;
}

export interface Copied {
  modelOf(slug: string): string | undefined;
  treeModelOf(slug: string): { modelId?: string | undefined } | undefined;
  contentNames(slug: string, procedureId: string): RunContentNames | undefined;
  servers(): Promise<CopiedServers>;
  toolProblem(slug: string, tool: string): Promise<string | undefined>;
  handOffProblem(slug: string, to: string): Promise<string | undefined>;
}

export interface CopiedReads {
  copied?: Copied | undefined;
}

export interface OpenedCopy {
  copied: Copied;
  agents: { list(): Promise<AgentDefinition[]>; one(slug: string): Promise<AgentDefinition | undefined> };
  procedures: { list(): Promise<Procedure[]>; get(ownerId: string, id: string): Promise<Procedure | undefined> };
  tools(): Promise<ToolContract[]>;
  account(): Promise<AccountDefault | undefined>;
  withGroups(procedure: Procedure): Promise<Procedure>;
}

const gone = (ownerId: string, copy: string): ApplicationFailure =>
  ApplicationFailure.nonRetryable(`the copy this run took when it started is gone (${copy.slice(0, 12)} of ${ownerId}), so it cannot go on`, 'RunCopyGone');

export async function openRunCopy(source: CopySource, live: Pick<AgentRegistry, 'agent' | 'agents' | 'tools'>, ownerId: string, copy: string): Promise<OpenedCopy> {
  const read = async <T>(names: readonly string[]): Promise<T[]> => {
    const found = new Map((await source.contents.getDefinitionContentsNamed(ownerId, names)).map((one: KeptContents) => [one.name, one.contents]));
    return names.map((name) => {
      const contents = found.get(name);
      if (contents === undefined) throw gone(ownerId, copy);
      return JSON.parse(contents) as T;
    });
  };
  const [run] = await read<RunCopy>([copy]) as [RunCopy];

  const agentWas = async (slug: string): Promise<{ was: Omit<AgentDefinition, 'version'>; version: string } | undefined> => {
    const held = run.agents[slug];
    if (!held) return undefined;
    const [was] = await read<Omit<AgentDefinition, 'version'>>([held.name]);
    return { was: was!, version: held.version };
  };
  const procedures = async (ids: readonly string[]): Promise<Procedure[]> => {
    const held = ids.flatMap((id) => run.procedures[id] ?? []);
    return (await read<Omit<Procedure, 'version'>>(held.map((one) => one.name))).map((procedure, at) => ({ ...procedure, version: held[at]!.version }));
  };

  return {
    agents: {
      async one(slug) {
        const held = await agentWas(slug);
        const now = held && await live.agent(ownerId, slug);
        return now ? asCopied(held.was, held.version, now) : undefined;
      },
      async list() {
        const held = Object.entries(run.agents);
        const [then, now] = await Promise.all([read<Omit<AgentDefinition, 'version'>>(held.map(([, agent]) => agent.name)), live.agents(ownerId)]);
        return held.flatMap(([slug, agent], at) => {
          const today = now.find((one) => one.slug === slug);
          return today ? [asCopied(then[at]!, agent.version, today)] : [];
        });
      },
    },
    procedures: {
      list: () => procedures(Object.keys(run.procedures)),
      get: async (_ownerId, id) => (await procedures([id]))[0],
    },
    async tools() {
      const there = new Set((await live.tools(ownerId)).map((tool) => tool.name));
      return read<ToolContract>(Object.entries(run.tools).filter(([name]) => there.has(name)).map(([, tool]) => tool.name));
    },
    account: async () => run.account,
    withGroups: async (procedure) => withGroupsUsed(procedure, await read<GroupDefinition>(Object.values(run.groups))),
    copied: {
      modelOf: (slug) => run.agents[slug]?.modelId,
      treeModelOf: (slug) => run.agents[slug]?.tree,
      contentNames(slug, procedureId) {
        const [agent, procedure] = [run.agents[slug], run.procedures[procedureId]];
        return agent && procedure && { agent: agent.name, procedure: procedure.name };
      },
      async servers() {
        const held = Object.entries(run.servers);
        const servers = await read<CopiedServer>(held.map(([, name]) => name));
        return { servers: new Map(held.map(([name], at) => [name, servers[at]!])), enabled: run.enabled };
      },
      async handOffProblem(slug, to) {
        const [held, now] = await Promise.all([agentWas(slug), live.agent(ownerId, slug)]);
        if (!held || !now) return undefined;
        const [had, has] = [(held.was.agents ?? []).includes(to), (now.agents ?? []).includes(to)];
        if (!had && has) return `${slug} was allowed to hand work to ${to} after this run started, so this run does not. The next run does.`;
        if (had && !has) return `${slug} was stopped from handing work to ${to} while this run was going, so it was not handed over.`;
        return undefined;
      },
      async toolProblem(slug, tool) {
        const [held, now] = await Promise.all([agentWas(slug), live.agent(ownerId, slug)]);
        if (!held || !now) return undefined;
        const [had, has] = [held.was.tools.includes(tool), now.tools.includes(tool)];
        if (!had && has) return `${tool} was given to ${slug} after this run started, so this run does not have it. The next run does.`;
        if (had && !has) return `${tool} was taken away from ${slug} while this run was going, so it was not run.`;
        if (!had && tool !== HANDOVER_TOOL) return undefined;
        const kept = run.tools[tool];
        const there = (await live.tools(ownerId)).some((one) => one.name === tool);
        if (kept && !there) return `${tool} was removed while this run was going (it was deleted, or the extension it came with was switched off), so it was not run.`;
        if (!kept && there) return `${tool} could not be used when this run started, so this run goes on without it. The next run has it.`;
        if (kept && kept.built !== (source.built ?? builtToolShapes)().get(tool)) return `Koala was updated while this run was going and ${tool} no longer takes what this run was told it takes, so it was not run. A new run is told the new way.`;
        return undefined;
      },
    },
  };
}

export async function registryFor<R extends Pick<AgentRegistry, 'ofRun'>>(registry: R, run: { ownerId: string; copy?: string | undefined }): Promise<Omit<R, 'ofRun'> & CopiedReads> {
  return run.copy ? registry.ofRun(run.ownerId, run.copy) as unknown as Promise<Omit<R, 'ofRun'> & CopiedReads> : registry;
}
