import {
  checkProcedure,
  procedureErrors,
  readProcedure,
  type Procedure,
  type ProcedureProblem,
  type GroupDefinition,
} from '@koala/agent-engine/procedure';
import { builderCodeToProcedure, placeUnplaced } from '@koala/agent-engine/procedure-builder';
import type { OwnedProcedure, ProcedureStore, UnreadableProcedure } from '../../engine-host/registries/procedure-store.js';
import { trackRecordsByModel, type RunEffort, type TrackRecord } from '@koala/agent-engine/procedure';
import { requiredGrants, type RequiredGrant } from '@koala/agent-engine/procedure';
import { platformCatalogue, platformGroups } from '../../extensions/installed.js';
import { seededProcedures } from '../../extensions/seeds.js';
import { contentNameOf } from '../../platform/index.js';
import { procedureContents } from '../lib/definition-versions.js';
import { switchedOffProblems, type HiddenVocabulary } from '../lib/extension-settings.js';
import type { Comparison, DefinitionRef, DeletedDefinition, MovedOn, OpenedVersion, SaveFrom, VersionView } from './DefinitionVersions.js';
import type { ProcedureSaves } from './ProcedureSaves.js';

export interface ProcedureServiceOptions {
  procedures: Pick<ProcedureStore, 'list' | 'problems' | 'shown'>;
  saves: ProcedureSaves;
  known(ownerId: string): Promise<{ tools: ReadonlySet<string>; agents: ReadonlySet<string> }>;
  builtIns?: ReadonlySet<string> | undefined;
  hidden?: ((ownerId: string) => Promise<HiddenVocabulary>) | undefined;
  published?: ((ownerId: string) => Promise<GroupDefinition[]>) | undefined;
  effort: { list(ownerId: string, procedureId: string): Promise<RunEffort[]> };
}

export interface ProcedureSummary {
  id: string;
  version: string;
  name: string;
  describe: string;
  mine: boolean;
  ofBuiltIn: boolean;
  requires: RequiredGrant[];
}

export interface ShownProcedure {
  procedure: Procedure;
  mine: boolean;
  contentName: string;
}

export type SaveOutcome =
  | { saved: true; procedure: Procedure; contentName: string; problems: ProcedureProblem[]; unchanged?: true }
  | { saved: false; problems: ProcedureProblem[]; movedOn?: MovedOn | undefined };

export type ReadyToSave =
  | { ready: true; procedure: Procedure; problems: ProcedureProblem[] }
  | { ready: false; problems: ProcedureProblem[] };

const withoutOwner = ({ ownerId: _ownerId, ...procedure }: OwnedProcedure): Procedure => procedure;
const refOf = (ownerId: string, id: string): DefinitionRef => ({ ownerId, kind: 'procedure', id });

export class ProcedureService {
  private readonly catalogue = platformCatalogue();

  private readonly builtIns: ReadonlySet<string>;

  constructor(private readonly options: ProcedureServiceOptions) {
    this.builtIns = options.builtIns ?? new Set(seededProcedures().map((procedure) => procedure.id));
  }

  async list(ownerId: string): Promise<{ procedures: ProcedureSummary[]; unreadable: UnreadableProcedure[] }> {
    const [procedures, problems, published] = await Promise.all([
      this.options.procedures.list(ownerId),
      this.options.procedures.problems(ownerId),
      this.options.published?.(ownerId) ?? [],
    ]);
    const groups = [...platformGroups(), ...published];
    const unreadable = [...problems];
    const summaries: ProcedureSummary[] = [];
    for (const procedure of procedures) {
      let requires: RequiredGrant[];
      try {
        requires = requiredGrants(procedure, groups);
      } catch (error) {
        unreadable.push({ id: procedure.id, report: (error as Error).message });
        continue;
      }
      summaries.push({
        id: procedure.id,
        version: procedure.version,
        name: procedure.name,
        describe: procedure.describe,
        mine: procedure.ownerId === ownerId,
        ofBuiltIn: this.builtIns.has(procedure.id),
        requires,
      });
    }

    return { procedures: summaries.sort((a, b) => a.name.localeCompare(b.name)), unreadable };
  }

  async get(ownerId: string, id: string): Promise<ShownProcedure | undefined> {
    const found = (await this.options.procedures.list(ownerId)).find((procedure) => procedure.id === id);
    return found ? { procedure: withoutOwner(found), mine: found.ownerId === ownerId, contentName: contentNameOf(procedureContents(found)) } : undefined;
  }

  async trackRecords(ownerId: string, id: string): Promise<TrackRecord[]> {
    return trackRecordsByModel(await this.options.effort.list(ownerId, id));
  }

  async check(ownerId: string, source: unknown): Promise<ProcedureProblem[]> {
    return (await this.checked(ownerId, source)).problems;
  }

  async checked(ownerId: string, source: unknown): Promise<ReadyToSave> {
    const read = readProcedure(source as Record<string, unknown>);
    if (!read.ok) return { ready: false, problems: read.problems };
    const problems = [
      ...checkProcedure(read.procedure, { catalogue: this.catalogue, groups: await this.groupsFor(ownerId), known: await this.options.known(ownerId) }),
      ...await this.switchedOff(ownerId, read.procedure),
    ];
    return procedureErrors(problems).length > 0 ? { ready: false, problems } : { ready: true, procedure: read.procedure, problems };
  }

  private async groupsFor(ownerId: string): Promise<GroupDefinition[]> {
    return [...platformGroups(), ...(await this.options.published?.(ownerId) ?? [])];
  }

  private async switchedOff(ownerId: string, procedure: Procedure): Promise<ProcedureProblem[]> {
    return this.options.hidden ? switchedOffProblems(procedure, await this.options.hidden(ownerId)) : [];
  }

  async save(ownerId: string, id: string, source: unknown, how: SaveFrom): Promise<SaveOutcome> {
    const read = readProcedure(source as Record<string, unknown>);
    if (read.ok && read.procedure.id !== id) {
      return { saved: false, problems: [{ severity: 'error', message: `this procedure is "${read.procedure.id}", not "${id}"` }] };
    }
    const checked = await this.checked(ownerId, source);
    if (!checked.ready) return { saved: false, problems: checked.problems };

    const kept = await this.options.saves.keep(ownerId, checked.procedure, how, (row) => this.options.procedures.shown(ownerId, id, row));
    if (!kept.kept) return { saved: false, problems: [], movedOn: kept.movedOn };
    return { saved: true, procedure: kept.procedure, contentName: kept.contentName, problems: checked.problems, ...(kept.unchanged ? { unchanged: true } : {}) };
  }

  async saveBuilderCode(ownerId: string, id: string, code: unknown, how: SaveFrom): Promise<SaveOutcome> {
    if (typeof code !== 'string') return { saved: false, problems: [{ severity: 'error', message: 'send the builder code as "code"' }] };
    const parsed = builderCodeToProcedure(code, { catalogue: this.catalogue, groups: await this.groupsFor(ownerId) });
    if (!parsed.ok) {
      return { saved: false, problems: parsed.problems.map((problem) => ({ severity: 'error', message: `line ${problem.line}, column ${problem.column}: ${problem.message}` })) };
    }
    const previous = await this.get(ownerId, id);
    return this.save(ownerId, id, placeUnplaced(parsed.procedure, parsed.unplaced, previous?.procedure), how);
  }

  async remove(ownerId: string, id: string): Promise<boolean> {
    return this.options.saves.remove(ownerId, id);
  }

  versions(ownerId: string, id: string): Promise<VersionView[]> {
    return this.options.saves.versions.list(refOf(ownerId, id));
  }

  version(ownerId: string, id: string, which: string): Promise<OpenedVersion | undefined> {
    return this.options.saves.versions.open(refOf(ownerId, id), which);
  }

  compare(ownerId: string, id: string, before: string, after: string): Promise<Comparison | undefined> {
    return this.options.saves.versions.compare(refOf(ownerId, id), before, after);
  }

  async deleted(ownerId: string): Promise<DeletedDefinition[]> {
    const [procedures, unreadable] = await Promise.all([this.options.procedures.list(ownerId), this.options.procedures.problems(ownerId)]);
    return this.options.saves.versions.deleted(ownerId, 'procedure', new Set([...procedures, ...unreadable].map((one) => one.id)));
  }

  async restore(ownerId: string, id: string, which: string, how: SaveFrom): Promise<SaveOutcome | undefined> {
    const old = await this.version(ownerId, id, which);
    if (!old) return undefined;
    return this.save(ownerId, id, old.contents, { ...how, ...(old.version ? { restores: old.version.number } : {}) });
  }
}
