import type { Watching } from '../../platform/index.js';
import type { DefinitionKind } from '../lib/definition-versions.js';
import type { EngineStore } from '../store.js';

export const DEFINITION_SAVED = 'definition-saved';

export interface DefinitionSaved {
  kind: DefinitionKind;
  id: string;
  number: number;
}

export interface DefinitionSavesFollowed {
  store: Pick<EngineStore, 'watchDefinitionVersions'>;
  told(ownerId: string, saved: DefinitionSaved): void;
  procedureSaved(ownerId: string): void;
}

export const followDefinitionSaves = (deps: DefinitionSavesFollowed): Watching =>
  deps.store.watchDefinitionVersions(({ ownerId, kind, id, number, by }) => {
    if (by.kind === 'kept') return;
    deps.told(ownerId, { kind, id, number });
    if (kind === 'procedure') deps.procedureSaved(ownerId);
  });
