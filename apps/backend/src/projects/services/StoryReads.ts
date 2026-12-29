import { drawingOf, withoutWording, type GroupDefinition, type HostOperation, type Procedure, type ProcedureDrawing } from '@koala/agent-engine/procedure';
import type { DocumentRead, EngineStore } from '../../engine/index.js';
import { workflowOfRun } from '../../platform/index.js';
import type { AgentRegistry } from '../../engine-host/index.js';
import { treeWorkspaceRunId } from '../../engine-host/sandboxes/workspace-repos.js';
import type { Leaf } from '../lib/leaves.js';
import { groveAgentOf, resolveTreeType, type TreeTypeSpec } from '../lib/tree-types.js';

type RunEnding = Awaited<ReturnType<EngineStore['getRunEndings']>>[number];

export interface StoryReadsDeps {
  startedWith(workflowId: string): Promise<unknown[] | undefined>;
  vocabulary(ownerId: string): Promise<readonly { operations?: readonly HostOperation[] | undefined; groups?: readonly GroupDefinition[] | undefined }[]>;
  endings(ownerId: string, runIds: readonly string[]): Promise<RunEnding[]>;
  documents: { read(ownerId: string, workspace: string, path: string, at?: string): Promise<DocumentRead> };
  treeTypes(ownerId: string): Promise<TreeTypeSpec[]>;
  registry: Pick<AgentRegistry, 'agent' | 'procedure'>;
}

export interface WorkedBy {
  kind?: string | undefined;
  agent: { slug: string; name?: string | undefined };
  procedure?: { id: string; name: string } | undefined;
}

export const runInTurn = (turnId: string, runId: string): boolean => runId === turnId || runId.startsWith(`${turnId}-`);

export class StoryReads {
  constructor(private readonly deps: StoryReadsDeps) {}

  private async procedureRun(ownerId: string, runId: string): Promise<Procedure | undefined> {
    const [given] = await this.deps.startedWith(workflowOfRun(runId)) ?? [];
    const input = given as { ticket?: { runId?: string; ownerId?: string }; procedure?: Procedure } | undefined;
    return input?.ticket?.runId === runId && input.ticket.ownerId === ownerId ? input.procedure : undefined;
  }

  async drawing(ownerId: string, runId: string, asOwner: boolean): Promise<ProcedureDrawing | undefined> {
    const procedure = await this.procedureRun(ownerId, runId);
    if (!procedure) return undefined;
    const vocabulary = await this.deps.vocabulary(ownerId);
    const drawing = drawingOf(procedure, { operations: vocabulary.flatMap((one) => one.operations ?? []), groups: vocabulary.flatMap((one) => one.groups ?? []) });
    return asOwner ? drawing : withoutWording(drawing);
  }

  async endings(ownerId: string, turnId: string, runIds: readonly string[]): Promise<Omit<RunEnding, 'ownerId'>[]> {
    const found = await this.deps.endings(ownerId, runIds.filter((runId) => runInTurn(turnId, runId)));
    return found.map(({ ownerId: _ownerId, ...ending }) => ending);
  }

  async document(ownerId: string, treeId: string, leaf: Pick<Leaf, 'claim'>, path: string): Promise<DocumentRead> {
    if (!leaf.claim?.files?.includes(path)) return { ok: false, status: 404, error: `This story wrote no ${path}.` };
    return this.deps.documents.read(ownerId, treeWorkspaceRunId(treeId), path, leaf.claim.commit);
  }

  async workedBy(ownerId: string, treeType: string | undefined): Promise<WorkedBy> {
    const type = await resolveTreeType({ getTreeTypes: () => this.deps.treeTypes(ownerId) }, ownerId, treeType);
    const slug = groveAgentOf(type);
    const agent = await this.deps.registry.agent(ownerId, slug);
    const procedure = agent && await this.deps.registry.procedure(ownerId, agent.procedure);
    return {
      ...(type ? { kind: type.label } : {}),
      agent: { slug, ...(agent ? { name: agent.name } : {}) },
      ...(procedure ? { procedure: { id: procedure.id, name: procedure.name } } : {}),
    };
  }
}
