import { SwitchedOffError, switchedOffProblems, type HiddenVocabulary } from '../../engine/lib/extension-settings.js';
import { withGroupsUsed } from '../../engine/lib/run-copy.js';
import { platformGroups } from '../../extensions/installed.js';
import { openRunCopy, type CopiedReads, type CopySource } from './run-registry.js';
import type { GroupDefinition } from '@koala/agent-engine/procedure';
import {
  resolveAgent,
  visibleAgents,
  type AgentDefinition,
  contractsFor,
  BUILDER_TOOLS,
} from '@koala/agent-engine';
import type { MachineChoice, Procedure } from '@koala/agent-engine/procedure';
import { accountMachineFor, machineRunFor, type AccountDefault, type RunOn } from '../../machines/lib/machine-runs.js';
import { createStoredToolCatalogue, type ToolReader } from './tool-catalogue-store.js';
import { createProcedureStore, type OwnedProcedure, type ProcedureReader, type ProcedureStore } from './procedure-store.js';
import type { ToolContract } from '@koala/engine-core';
import { seededAgents } from '../../extensions/seeds.js';
import type { AgentDirectory } from './agent-directory.js';

export interface AgentStore {
  list(ownerId: string): Promise<AgentDefinition[]>;
}

export interface ToolCatalogue {
  list(ownerId: string): Promise<ToolContract[]>;
}

export interface Runnable {
  agent: AgentDefinition;
  procedure: Procedure;
  asSaved: Procedure;
  machine?: MachineChoice | undefined;
  inPlace?: boolean | undefined;
}

export interface AgentRegistry {
  agents(ownerId: string): Promise<AgentDefinition[]>;
  agent(ownerId: string, slug: string): Promise<AgentDefinition | undefined>;
  procedure(ownerId: string, id: string): Promise<OwnedProcedure | undefined>;
  procedures(ownerId: string): Promise<OwnedProcedure[]>;
  runnable(ownerId: string, slug: string, procedureId?: string, on?: RunOn): Promise<Runnable | undefined>;
  tools(ownerId: string): Promise<ToolContract[]>;
  callable(ownerId: string, slug: string): Promise<AgentDefinition[]>;
  shelf(ownerId: string): Promise<GroupDefinition[]>;
  accountDefault(ownerId: string): Promise<AccountDefault | undefined>;
  ofRun(ownerId: string, copy: string): Promise<RunRegistry>;
}

export type LiveOnly = 'ofRun' | 'shelf' | 'accountDefault' | 'procedures';

export type RunRegistry = Omit<AgentRegistry, LiveOnly> & CopiedReads;

export interface RegistryOptions {
  agentStore?: AgentStore | undefined;
  procedureStore?: Pick<ProcedureStore, 'list' | 'get'> | undefined;
  toolCatalogue?: ToolCatalogue | undefined;
  accountDefault?: ((ownerId: string) => Promise<AccountDefault | undefined>) | undefined;
  copies?: CopySource | undefined;
}

export function createStoredAgentRegistry(options: {
  agents: AgentDirectory;
  procedures: ProcedureReader;
  tools?: ToolReader | undefined;
  toolCatalogue?: ToolCatalogue | undefined;
  hidden?: ((ownerId: string) => Promise<HiddenVocabulary>) | undefined;
  published?: ((ownerId: string) => Promise<GroupDefinition[]>) | undefined;
  accountDefault?: ((ownerId: string) => Promise<AccountDefault | undefined>) | undefined;
  copies?: CopySource | undefined;
}): AgentRegistry {
  const hiddenFor = async (ownerId: string | undefined) => (ownerId && options.hidden ? options.hidden(ownerId) : undefined);
  const tools = catalogueFor(options);
  const registry = createAgentRegistry({
    agentStore: { list: (ownerId) => options.agents.agents(ownerId) },
    procedureStore: createProcedureStore({ sources: options.procedures, ...(options.published ? { published: options.published } : {}) }),
    ...(options.accountDefault ? { accountDefault: options.accountDefault } : {}),
    ...(tools ? {
      toolCatalogue: {
        list: async (ownerId: string) => {
          const hidden = await hiddenFor(ownerId);
          return (await tools.list(ownerId)).filter((tool) => !hidden?.tools.has(tool.name));
        },
      },
    } : {}),
  });
  const published = async (ownerId: string): Promise<GroupDefinition[]> => (options.published ? options.published(ownerId) : []);
  const refusingSwitchedOff = async (ownerId: string, found: Runnable | undefined): Promise<Runnable | undefined> => {
    const hidden = found && await hiddenFor(ownerId);
    const refused = hidden ? switchedOffProblems(found.asSaved, hidden) : [];
    if (found && refused.length > 0) throw new SwitchedOffError(found.procedure.id, refused);
    return found;
  };
  const stored: AgentRegistry = {
    ...registry,
    async runnable(ownerId, slug, procedureId, on) {
      const found = await refusingSwitchedOff(ownerId, await registry.runnable(ownerId, slug, procedureId, on));
      return found && { ...found, procedure: withGroupsUsed(found.procedure, await published(ownerId)) };
    },
    shelf: async (ownerId) => [...platformGroups(), ...await published(ownerId)],
    async ofRun(ownerId, copy) {
      const run = await readsOfRun(options.copies, stored, ownerId, copy);
      return { ...run, runnable: async (owner, slug, procedureId, on) => refusingSwitchedOff(owner, await run.runnable(owner, slug, procedureId, on)) };
    },
  };
  return stored;
}

async function readsOfRun(copies: CopySource | undefined, live: AgentRegistry, ownerId: string, copy: string): Promise<RunRegistry> {
  if (!copies) throw new Error('this registry reads no copies that runs took');
  const opened = await openRunCopy(copies, live, ownerId, copy);
  const { runnable, ...reads } = readsOver({
    agentStore: opened.agents,
    procedureStore: opened.procedures,
    toolCatalogue: { list: opened.tools },
    accountDefault: opened.account,
  });
  return {
    ...reads,
    agent: (_ownerId, slug) => opened.agents.one(slug),
    async runnable(...asked) {
      const found = await runnable(...asked);
      return found && { ...found, procedure: await opened.withGroups(found.procedure) };
    },
    copied: opened.copied,
  };
}

function catalogueFor(options: {
  tools?: ToolReader | undefined;
  toolCatalogue?: ToolCatalogue | undefined;
}): ToolCatalogue | undefined {
  if (options.toolCatalogue) return options.toolCatalogue;
  if (!options.tools) return undefined;

  const stored = createStoredToolCatalogue({ tools: options.tools });

  return { list: async (ownerId: string) => contractsFor(await stored.list(ownerId)) };
}

const seededAgentStore: AgentStore = { list: async () => seededAgents() };
const seededToolCatalogue: ToolCatalogue = { list: async () => contractsFor(BUILDER_TOOLS) };

export function createAgentRegistry(options: RegistryOptions = {}): AgentRegistry {
  const procedureStore = options.procedureStore ?? createProcedureStore({ sources: { list: async () => [] } });
  const registry: AgentRegistry = {
    ...readsOver({ agentStore: options.agentStore ?? seededAgentStore, procedureStore, toolCatalogue: options.toolCatalogue ?? seededToolCatalogue, accountDefault: options.accountDefault }),
    shelf: async () => platformGroups(),
    accountDefault: async (ownerId) => options.accountDefault?.(ownerId),
    ofRun: (ownerId, copy) => readsOfRun(options.copies, registry, ownerId, copy),
    procedures: (ownerId) => procedureStore.list(ownerId),
  };
  return registry;
}

interface ReadsFrom {
  agentStore: AgentStore;
  procedureStore: Pick<ProcedureStore, 'get'>;
  toolCatalogue: ToolCatalogue;
  accountDefault?: ((ownerId: string) => Promise<AccountDefault | undefined>) | undefined;
}

function readsOver(options: ReadsFrom): Omit<AgentRegistry, LiveOnly> {
  const { agentStore, procedureStore, toolCatalogue } = options;

  const agents = async (ownerId: string): Promise<AgentDefinition[]> =>
    visibleAgents(await agentStore.list(ownerId), ownerId);

  const agent = async (ownerId: string, slug: string): Promise<AgentDefinition | undefined> =>
    resolveAgent(await agentStore.list(ownerId), ownerId, slug);

  return {
    agents,
    agent,
    procedure: (ownerId, id) => procedureStore.get(ownerId, id),

    async runnable(ownerId: string, slug: string, procedureId?: string, on?: RunOn): Promise<Runnable | undefined> {
      const found = await agent(ownerId, slug);
      if (!found) return undefined;

      const own = !procedureId && found.procedure ? await procedureStore.get(ownerId, found.procedure) : undefined;
      const account = on && options.accountDefault ? await options.accountDefault(ownerId) : undefined;
      const fromAccount = accountMachineFor(on, found.model?.endpointId, account, own);
      const onMachine = machineRunFor(fromAccount ? { ...on, modelId: fromAccount } : on, found.model?.endpointId, procedureId, own);
      const procedure = onMachine?.inPlace ? own : await procedureStore.get(ownerId, onMachine?.procedureId ?? procedureId ?? found.procedure);
      if (!procedure) return undefined;

      return { agent: found, procedure, asSaved: procedure, ...(onMachine ? { machine: onMachine.machine, inPlace: onMachine.inPlace } : {}) };
    },

    async tools(ownerId: string): Promise<ToolContract[]> {
      return toolCatalogue.list(ownerId);
    },

    async callable(ownerId: string, slug: string): Promise<AgentDefinition[]> {
      const found = await agent(ownerId, slug);
      if (!found) return [];
      const allowed = new Set(found.agents ?? []);
      return (await agents(ownerId)).filter((candidate) => allowed.has(candidate.slug));
    },
  };
}
