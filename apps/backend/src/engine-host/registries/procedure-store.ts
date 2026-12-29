import {
  formatProcedureProblems,
  readAndCheckProcedure,
  stepNeedsFrom,
  type GroupDefinition,
  type NodeCatalogue,
  type Procedure,
} from '@koala/agent-engine/procedure';
import type { Need, ProcedureSource } from '@koala/agent-engine';
import { withBuiltIns } from '../../platform/lib/ownership.js';
import { HOST_OPERATIONS, platformCatalogue, platformGroups } from '../../extensions/installed.js';
import { seededProcedures } from '../../extensions/seeds.js';

export interface ProcedureReader {
  list(ownerId?: string): Promise<ProcedureSource[]>;
}

export type OwnedProcedure = Procedure & { ownerId?: string | undefined };

export interface ProcedureStoreOptions {
  sources: ProcedureReader;
  builtIns?: readonly Procedure[] | undefined;
  catalogue?: NodeCatalogue | undefined;
  groups?: readonly GroupDefinition[] | undefined;
  published?: ((ownerId: string) => Promise<readonly GroupDefinition[]>) | undefined;
}

export interface UnreadableProcedure {
  id: string;
  report: string;
}

export interface ProcedureStore {
  list(ownerId: string): Promise<OwnedProcedure[]>;
  get(ownerId: string, id: string): Promise<OwnedProcedure | undefined>;
  shown(ownerId: string, id: string, row: ProcedureSource | undefined): Promise<OwnedProcedure | undefined>;
  problems(ownerId: string): Promise<UnreadableProcedure[]>;
}

const cacheKey = (row: ProcedureSource): string => `${row.ownerId ?? 'builtin'}:${row.id}:${row.version}:${row.updatedAt}`;

export function createProcedureStore(options: ProcedureStoreOptions): ProcedureStore {
  const builtIns = options.builtIns ?? seededProcedures();
  const catalogue = options.catalogue ?? platformCatalogue();
  const groups = options.groups ?? platformGroups();
  const cache = new Map<string, { procedure?: Procedure; report?: string }>();

  const build = async (ownerId: string, rows: readonly ProcedureSource[]) => {
    const published = await options.published?.(ownerId) ?? [];
    const known = published.length > 0 ? [...groups, ...published] : groups;
    const shelf = published.map((group) => group.id).join(',');
    const owned: OwnedProcedure[] = [];
    const problems: UnreadableProcedure[] = [];

    for (const row of rows) {
      const key = `${cacheKey(row)}:${shelf}`;
      let entry = cache.get(key);
      if (!entry) {
        const read = readAndCheckProcedure(row.source, { catalogue, groups: known });
        entry = read.ok ? { procedure: read.procedure } : { report: formatProcedureProblems(read.problems) };
        cache.set(key, entry);
      }

      if (entry.procedure) owned.push({ ...entry.procedure, ownerId });
      else problems.push({ id: row.id, report: entry.report ?? 'could not be read' });
    }

    const all = withBuiltIns<OwnedProcedure>([...builtIns, ...owned], ownerId, (procedure) => procedure.id);
    return { procedures: all.map((procedure) => structuredClone(procedure)), problems };
  };

  const stored = async (ownerId: string) => build(ownerId, (await options.sources.list(ownerId)).filter((row) => row.ownerId === ownerId));
  const called = (id: string) => (procedure: OwnedProcedure): boolean => procedure.id === id;

  return {
    async list(ownerId) {
      return (await stored(ownerId)).procedures;
    },
    async get(ownerId, id) {
      return (await stored(ownerId)).procedures.find(called(id));
    },
    async shown(ownerId, id, row) {
      return (await build(ownerId, row ? [row] : [])).procedures.find(called(id));
    },
    async problems(ownerId) {
      return (await stored(ownerId)).problems;
    },
  };
}

export function stepNeedsReader(options: Pick<ProcedureStoreOptions, 'sources' | 'published'>): (ownerId: string, procedureId: string) => Promise<Need[]> {
  const store = createProcedureStore(options);
  return async (ownerId, procedureId) => {
    const procedure = await store.get(ownerId, procedureId);
    const published = await options.published?.(ownerId) ?? [];
    return stepNeedsFrom(procedure, HOST_OPERATIONS, [...platformGroups(), ...published]);
  };
}
