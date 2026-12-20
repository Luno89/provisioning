import type { AccountCommand, AppAccounts } from '../../infrastructure/index.js';
import type { AccessRevoked } from '../../platform/index.js';

export interface AppWithAccounts {
  id: string;
  ownerId?: string | undefined;
  gitappProjectId?: string | undefined;
  accounts: AppAccounts;
}

export interface AccountWork {
  deploymentId: string;
  container: string;
  command: string[];
}

const run = (app: AppWithAccounts, step: AccountCommand | 'edge' | 'none', personId: string): AccountWork[] =>
  typeof step === 'object' ? [{ deploymentId: app.id, container: step.container, command: [...step.command, personId] }] : [];

const disabling = (app: AppWithAccounts, personId: string): AccountWork[] =>
  app.ownerId === personId
    ? run(app, app.accounts.endSessions, personId)
    : [...run(app, app.accounts.disable, personId), ...run(app, app.accounts.endSessions, personId)];

export function accountWorkFor(event: AccessRevoked, apps: readonly AppWithAccounts[]): AccountWork[] {
  switch (event.because) {
    case 'removed-from-project':
      return apps.filter((app) => app.gitappProjectId === event.projectId && app.ownerId !== event.personId).flatMap((app) => disabling(app, event.personId));
    case 'account-removed':
      return apps.flatMap((app) => disabling(app, event.personId));
    case 'signed-out-everywhere':
    case 'password-or-2fa':
      return apps.flatMap((app) => run(app, app.accounts.endSessions, event.personId));
    case 'role-narrowed':
      return [];
  }
}
