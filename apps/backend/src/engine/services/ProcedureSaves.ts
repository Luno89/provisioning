import { readProcedure, type Procedure } from '@koala/agent-engine/procedure';
import { contentNameOf, type Database, type Tx } from '../../platform/index.js';
import { numberOf, procedureContents, type DefinitionContents } from '../lib/definition-versions.js';
import type { ProcedureSource } from '../lib/procedure-source.js';
import type { EngineStore } from '../store.js';
import { DefinitionVersions, type DefinitionRef, type MovedOn, type SaveFrom, type Standing, type VersionStore } from './DefinitionVersions.js';

export type ProcedureSaveStore = VersionStore & Pick<EngineStore, 'getProcedure' | 'saveProcedure' | 'deleteProcedure'>;

export type OwnedByThem = Procedure & { ownerId?: string | undefined };

export type KeptProcedure =
  | { kept: true; procedure: Procedure; contentName: string; unchanged?: true }
  | { kept: false; movedOn: MovedOn };

const refOf = (ownerId: string, id: string): DefinitionRef => ({ ownerId, kind: 'procedure', id });

function contentsOfRow(row: ProcedureSource): DefinitionContents {
  const read = readProcedure(row.source);
  return read.ok ? procedureContents(read.procedure) : { unreadable: row.source };
}

const standingRow = (row: ProcedureSource | undefined): Standing | undefined =>
  (row ? { number: numberOf(row.version), contents: contentsOfRow(row), mine: true } : undefined);

const standingShown = (shown: OwnedByThem | undefined): Standing | undefined =>
  (shown ? { number: numberOf(shown.version), contents: procedureContents(shown), mine: shown.ownerId !== undefined } : undefined);

export class ProcedureSaves {
  readonly versions: DefinitionVersions;

  constructor(private readonly deps: {
    store: ProcedureSaveStore;
    transaction: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>;
    now?: (() => string) | undefined;
  }) {
    this.versions = new DefinitionVersions(deps.store, deps.now);
  }

  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.deps.transaction(work);
  }

  async keep(ownerId: string, procedure: Procedure, how: SaveFrom, shownFor: (row: ProcedureSource | undefined) => Promise<OwnedByThem | undefined>): Promise<KeptProcedure> {
    return this.deps.transaction(async (tx) => {
      const of = refOf(ownerId, procedure.id);
      const row = await this.deps.store.getProcedure(ownerId, procedure.id, tx);
      const shown = standingShown(await shownFor(row));
      const already = await this.versions.alreadySaved(of, shown, procedureContents(procedure), how, tx);
      if (already) return { kept: true, procedure: { ...procedure, version: String(already.number) }, contentName: already.name };
      const movedOn = await this.versions.movedOn(of, shown, how.from, tx);
      if (movedOn) return { kept: false, movedOn };
      const name = contentNameOf(procedureContents(procedure));
      if (shown?.mine && contentNameOf(shown.contents) === name) return { kept: true, unchanged: true, procedure: { ...procedure, version: String(shown.number) }, contentName: name };
      return { kept: true, ...(await this.replace(tx, ownerId, procedure, how, standingRow(row) ?? shown)) };
    });
  }

  async moveOn(tx: Tx, row: ProcedureSource & { ownerId: string }, procedure: Procedure, operation: string): Promise<void> {
    await this.replace(tx, row.ownerId, procedure, { by: { kind: 'operation', operation } }, standingRow(row));
  }

  private async replace(tx: Tx, ownerId: string, procedure: Procedure, how: Pick<SaveFrom, 'by' | 'restores'>, standing: Standing | undefined): Promise<{ procedure: Procedure; contentName: string }> {
    const version = await this.versions.add(refOf(ownerId, procedure.id), procedureContents(procedure), how, standing, tx);
    const numbered: Procedure = { ...procedure, version: String(version.number) };
    await this.deps.store.saveProcedure({ id: procedure.id, ownerId, version: numbered.version, source: JSON.stringify(numbered, null, 2), updatedAt: version.at }, tx);
    return { procedure: numbered, contentName: version.name };
  }

  async remove(ownerId: string, id: string): Promise<boolean> {
    return this.deps.transaction(async (tx) => {
      const standing = standingRow(await this.deps.store.getProcedure(ownerId, id, tx));
      if (!standing) return false;
      await this.versions.keepAsItStands(refOf(ownerId, id), standing, tx);
      await this.deps.store.deleteProcedure(ownerId, id, tx);
      return true;
    });
  }

  async keepAsTheyStand(rows: readonly ProcedureSource[]): Promise<number> {
    let kept = 0;
    for (const { ownerId, id } of rows) {
      if (ownerId === undefined) continue;
      kept += await this.deps.transaction(async (tx) => {
        const standing = standingRow(await this.deps.store.getProcedure(ownerId, id, tx));
        if (!standing) return 0;
        await this.versions.keepAsItStands(refOf(ownerId, id), standing, tx);
        return 1;
      });
    }
    return kept;
  }
}

export const procedureSavesFor = (db: Pick<Database, 'transaction' | 'engine'>, now?: () => string): ProcedureSaves =>
  new ProcedureSaves({ store: db.engine, transaction: (work) => db.transaction(work), now });
