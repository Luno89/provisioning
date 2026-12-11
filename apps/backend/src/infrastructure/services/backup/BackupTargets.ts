import type { BackupTarget, CheckBucketKeys } from '../../lib/backup-targets.js';
import type { CredentialService } from '../CredentialService.js';
import type { FetchLike } from '../OvhClient.js';
import type { DependencyReporter } from '../../../platform/index.js';
import { OvhObjectStorage } from './OvhObjectStorage.js';

export interface BackupTargetDeps {
  credentials: Pick<CredentialService, 'ovhAccountOf'>;
  checkBucketKeys: CheckBucketKeys;
  fetchImpl?: FetchLike | undefined;
  reporter: DependencyReporter;
}

export const BACKUP_TARGETS: readonly ((deps: BackupTargetDeps) => BackupTarget)[] = [
  (deps) => new OvhObjectStorage({ accountOf: (ownerId) => deps.credentials.ovhAccountOf(ownerId), checkBucketKeys: deps.checkBucketKeys, fetchImpl: deps.fetchImpl, reporter: deps.reporter }),
];

export class BackupTargets {
  private readonly all: readonly BackupTarget[];

  constructor(deps: BackupTargetDeps) {
    this.all = BACKUP_TARGETS.map((make) => make(deps));
  }

  named(name: string): BackupTarget {
    const found = this.all.find((target) => target.name === name);
    if (!found) throw new Error(`Koala has no backup target named ${name}; it has ${this.all.map((target) => target.name).join(', ')}`);
    return found;
  }
}
