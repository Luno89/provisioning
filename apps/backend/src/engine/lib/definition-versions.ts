import type { Persona, PersonaRecord } from '@koala/agent-engine';
import type { Procedure } from '@koala/agent-engine/procedure';

export type DefinitionKind = 'procedure' | 'agent';

export type ContentKind = DefinitionKind | 'tool' | 'server' | 'group' | 'run';

export type SavedBy =
  | { kind: 'person'; id: string }
  | { kind: 'agent'; agent: string; runId: string }
  | { kind: 'operation'; operation: string }
  | { kind: 'kept' };

export interface DefinitionVersion {
  ownerId: string;
  kind: DefinitionKind;
  id: string;
  number: number;
  name: string;
  at: string;
  by: SavedBy;
  from?: string | undefined;
  restores?: number | undefined;
  changed: string[];
}

export type NewDefinitionVersion = Omit<DefinitionVersion, 'number'>;

export interface DefinitionHead {
  ownerId: string;
  kind: DefinitionKind;
  id: string;
  last: number;
  name: string;
  at: string;
}

export interface KeptContents {
  ownerId: string;
  name: string;
  kind: ContentKind;
  contents: string;
}

export type DefinitionContents = Record<string, unknown>;

export function procedureContents(procedure: Procedure & { ownerId?: string | undefined }): DefinitionContents {
  const { version: _version, ownerId: _ownerId, ...contents } = procedure;
  return contents;
}

export function agentRecordOf(agent: PersonaRecord): PersonaRecord {
  const record: Record<Exclude<keyof PersonaRecord, 'agents'>, unknown> = {
    slug: agent.slug,
    ownerId: agent.ownerId,
    name: agent.name,
    description: agent.description,
    version: agent.version,
    prompt: agent.prompt,
    guidance: agent.guidance,
    returns: agent.returns,
    failures: agent.failures,
    procedure: agent.procedure,
    environment: agent.environment,
    maxEffect: agent.maxEffect,
    budget: agent.budget,
    sampling: agent.sampling,
    model: agent.model,
    environmentSpec: agent.environmentSpec,
    interface: agent.interface,
    egressMode: agent.egressMode,
    concludeAfterMinutes: agent.concludeAfterMinutes,
  };
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as unknown as PersonaRecord;
}

export function agentContents(agent: Persona): DefinitionContents {
  const { version: _version, ownerId: _ownerId, ...definition } = agentRecordOf(agent);
  return { ...definition, tools: [...agent.tools].sort(), servers: [...(agent.servers ?? [])].sort(), agents: [...(agent.agents ?? [])].sort() };
}

export const numberOf = (version: string | undefined): number => (version && /^\d+$/.test(version) ? Number(version) : 0);
