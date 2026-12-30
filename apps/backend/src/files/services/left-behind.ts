import type { AccessRevocations } from '../../platform/index.js';
import type { StoredFiles } from './StoredFiles.js';

export interface LeftBehindDeps {
  files: Pick<StoredFiles, 'removeOwned'>;
  revocations: Pick<AccessRevocations, 'listen'>;
  ownerId: string | undefined;
  sessions: { browserSessionsOf(personId: string): Promise<readonly unknown[]> };
}

export function removeWhatTheyLeft(deps: LeftBehindDeps): void {
  deps.revocations.listen(async ({ personId, because, left }) => {
    if (personId === deps.ownerId || !(left || because === 'account-removed')) return;
    if ((await deps.sessions.browserSessionsOf(personId)).length === 0) await deps.files.removeOwned(personId);
  });
}
