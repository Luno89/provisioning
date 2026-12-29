import type { Persona } from '@koala/agent-engine';
import { CODE_KINDS, formatProcedureProblems, type Procedure, type ProcedureProblem } from '@koala/agent-engine/procedure';
import { refuse, textArgument, type ToolHandler, type ToolOutcome } from '@koala/engine-core';
import type { ProcedureService, ReadyToSave } from '../../engine/index.js';
import { platformCatalogue, platformGroups } from '../../extensions/installed.js';

export type ProcedureWriter = Pick<ProcedureService, 'checked' | 'save'>;

export interface ProcedureScope {
  procedures(ownerId: string): Promise<(Procedure & { ownerId?: string | undefined })[]>;
  personas(ownerId: string): Promise<Persona[]>;
  toolNames(ownerId: string): Promise<string[]>;
}

export interface ProcedureToolOptions {
  procedures: ProcedureWriter;
  scope: ProcedureScope;
}

const sourceOf = (parsed: Record<string, unknown>): string | Record<string, unknown> | undefined => {
  const value = parsed.source;
  if (typeof value === 'string' && value.trim()) return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
};

const versionIn = (from: unknown): number | undefined | 'unreadable' => {
  if (from === undefined || from === null || from === '') return undefined;
  const said = String(from);
  return /^\d+$/.test(said) ? Number(said) : 'unreadable';
};

const withoutOwner = ({ ownerId: _ownerId, ...procedure }: Procedure & { ownerId?: string | undefined }): Procedure => procedure;

export function createProcedureTools(options: ProcedureToolOptions): Record<string, ToolHandler> {
  const catalogue = platformCatalogue();

  const check = async (ownerId: string, source: string | Record<string, unknown>): Promise<ReadyToSave> => {
    const checked = await options.procedures.checked(ownerId, source);
    if (!checked.ready) return checked;
    const written = [
      ...checked.procedure.nodes.filter((node) => CODE_KINDS.includes(node.kind)).map((node) => ({ node: node.id })),
      ...checked.procedure.groups.flatMap((group) => group.nodes.filter((node) => CODE_KINDS.includes(node.kind)).map((node) => ({ node: node.id, group: group.id }))),
    ];
    if (written.length === 0) return checked;

    return {
      ready: false,
      problems: written.map((where) => ({
        severity: 'error' as const,
        ...where,
        message: 'is a code node, and a procedure written from here may not run code a person has not read',
      })),
    };
  };

  return {
    async list_references({ caller }): Promise<ToolOutcome> {
      const ownerId = caller.ownerId ?? '';
      const [personas, tools] = await Promise.all([options.scope.personas(ownerId), options.scope.toolNames(ownerId)]);

      const text = [
        'TOOLS a Call Tool node can call',
        ...[...tools].sort().map((name) => `- ${name}`),
        '',
        'PERSONAS a Delegate or Fan Out node can hand work to',
        ...personas.slice().sort((a, b) => a.slug.localeCompare(b.slug)).map((one) => `- ${one.slug}: ${one.description}`),
        '',
        'NODE KINDS',
        ...catalogue.list().map((definition) => `- ${definition.kind}: ${definition.title}`),
        '',
        'GROUPS',
        ...platformGroups().map((group) => `- ${group.id}: ${group.title}`),
      ].join('\n');

      return { ok: true, digest: text, content: text };
    },

    async read_procedure({ parsed, caller }): Promise<ToolOutcome> {
      const ownerId = caller.ownerId ?? '';
      const all = await options.scope.procedures(ownerId);
      const id = textArgument(parsed, 'procedure');

      if (!id) {
        const text = all
          .map((one) => `- ${one.id} v${one.version}${one.ownerId ? ' (your copy)' : ''}: ${one.name}`)
          .sort()
          .join('\n');
        return { ok: true, digest: text || 'there are no procedures yet', content: text };
      }

      const found = all.find((one) => one.id === id);
      if (!found) return refuse(`there is no procedure called "${id}"`);

      const text = JSON.stringify(withoutOwner(found), null, 2);
      return { ok: true, digest: text, content: text };
    },

    async check_procedure({ parsed, caller }): Promise<ToolOutcome> {
      const source = sourceOf(parsed);
      if (!source) return refuse('this call needs a "source"');

      const checked = await check(caller.ownerId ?? '', source);
      if (!checked.ready) {
        const report = formatProcedureProblems([...checked.problems]);
        return { ok: false, digest: report, content: report };
      }

      const warnings = checked.problems.length > 0 ? `\n${formatProcedureProblems(checked.problems)}` : '';
      const said = `checks clean: ${checked.procedure.id}${warnings}`;
      return { ok: true, digest: said, content: said };
    },

    async save_procedure({ parsed, caller }): Promise<ToolOutcome> {
      const source = sourceOf(parsed);
      if (!source) return refuse('this call needs a "source"');

      const ownerId = caller.ownerId;
      if (!ownerId) return refuse('this run has no owner to save a procedure for');

      const { agentSlug, runId } = caller;
      if (!agentSlug || !runId) return refuse('this call says neither which agent nor which run it comes from, so a version could not say who saved it');
      const from = versionIn(parsed.from);
      if (from === 'unreadable') return refuse('"from" is the number of the version you edited, as read_procedure showed it, for example 3');

      const unsaved = (problems: readonly ProcedureProblem[]): ToolOutcome => {
        const report = formatProcedureProblems([...problems]);
        return { ok: false, digest: `not saved — it does not check clean:\n${report}`, content: report };
      };
      const checked = await check(ownerId, source);
      if (!checked.ready) return unsaved(checked.problems);

      const kept = await options.procedures.save(ownerId, checked.procedure.id, checked.procedure, {
        by: { kind: 'agent', agent: agentSlug, runId },
        ...(from !== undefined ? { from } : {}),
      });
      if (!kept.saved) {
        return kept.movedOn
          ? refuse(`not saved — ${kept.movedOn.error} Read it with read_procedure, make your change to what it answers, and send that version's number as "from".`)
          : unsaved(kept.problems);
      }

      const version = `${kept.procedure.id} v${kept.procedure.version}`;
      const said = kept.unchanged ? `nothing changed, so your own copy is still ${version}` : `saved as your own copy: ${version}`;
      return { ok: true, digest: said, content: said };
    },
  };
}
