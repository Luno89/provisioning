import { createProcedureStore } from '../../engine-host/registries/procedure-store.js';
import type { Database } from '../../platform/lib/db-interface.js';
import type { SavedBy } from '../lib/definition-versions.js';
import { ProcedureService, type ProcedureServiceOptions } from '../services/ProcedureService.js';
import { procedureSavesFor } from '../services/ProcedureSaves.js';

export const procedureServiceOn = (db: Database, over: Partial<ProcedureServiceOptions> & { now?: () => string } = {}): ProcedureService => {
  const { now = () => '2026-09-16T00:00:00.000Z', ...options } = over;
  return new ProcedureService({
    procedures: createProcedureStore({
      sources: { list: (ownerId) => db.engine.getProcedures(ownerId) },
      ...(options.published ? { published: options.published } : {}),
    }),
    saves: procedureSavesFor(db, now),
    known: async () => ({ tools: new Set(['list_tasks']), agents: new Set(['research']) }),
    effort: { list: (ownerId, procedureId) => db.engine.getRunEffort(ownerId, procedureId) },
    ...options,
  });
};

export const byPerson = (id: string): SavedBy => ({ kind: 'person', id });
