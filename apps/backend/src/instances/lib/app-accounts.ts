import type { AccountCommand, AppAccounts } from '../../infrastructure/index.js';
import { sessionCommandOf } from '../../infrastructure/lib/sign-in-spec.js';
import type { AccessRevoked, Claim } from '../../platform/index.js';

export interface AppWithAccounts {
  id: string;
  ownerId?: string | undefined;
  gitappProjectId?: string | undefined;
  accounts: AppAccounts;
}

export type AppApiWork = 'end-sessions' | 'disable' | 'remove-for-good';

export type AccountWork =
  | { deploymentId: string; container: string; command: string[] }
  | { deploymentId: string; api: AppApiWork; personId: string };

const run = (app: AppWithAccounts, step: AccountCommand | 'api' | undefined, api: AppApiWork, personId: string): AccountWork[] => {
  if (step === undefined) return [];
  return step === 'api' ? [{ deploymentId: app.id, api, personId }] : [{ deploymentId: app.id, container: step.container, command: [...step.command, personId] }];
};

const ending = (app: AppWithAccounts, personId: string): AccountWork[] => {
  const { endSessions } = app.accounts;
  return run(app, endSessions === 'api' ? 'api' : sessionCommandOf(endSessions), 'end-sessions', personId);
};

const disabling = (app: AppWithAccounts, personId: string): AccountWork[] => {
  if (app.ownerId === personId) return ending(app, personId);
  const { disable } = app.accounts;
  return [...run(app, disable === 'none' ? undefined : disable, 'disable', personId), ...ending(app, personId)];
};

const removing = (app: AppWithAccounts, personId: string): AccountWork[] => {
  const { removeForGood } = app.accounts;
  if (app.ownerId === personId || removeForGood === 'none') return disabling(app, personId);
  return run(app, removeForGood, 'remove-for-good', personId);
};

export function accountWorkFor(event: AccessRevoked, apps: readonly AppWithAccounts[]): AccountWork[] {
  switch (event.because) {
    case 'removed-from-project':
      return apps.filter((app) => app.gitappProjectId === event.projectId && app.ownerId !== event.personId).flatMap((app) => disabling(app, event.personId));
    case 'account-removed':
      return apps.flatMap((app) => removing(app, event.personId));
    case 'signed-out-everywhere':
    case 'password-or-2fa':
      return apps.flatMap((app) => ending(app, event.personId));
    case 'removed-from-app':
      return apps.filter((app) => app.id === event.appId && app.ownerId !== event.personId).flatMap((app) => disabling(app, event.personId));
    case 'app-role-lowered':
      return apps.filter((app) => app.id === event.appId).flatMap((app) => ending(app, event.personId));
    case 'role-narrowed':
      return [];
  }
}

export interface Admission {
  deploymentId: string;
  as: string;
}

export function admissionsFor(person: { sub: string; claims: readonly Claim[] }, apps: readonly AppWithAccounts[], adminOf: (app: AppWithAccounts) => string): Admission[] {
  return apps.filter((app) => app.accounts.admit === 'api').flatMap((app) => {
    if (app.ownerId === person.sub) return [{ deploymentId: app.id, as: adminOf(app) }];
    const held = person.claims.find((claim): claim is Extract<Claim, { role: 'app' }> => claim.role === 'app' && claim.app === app.id);
    return held ? [{ deploymentId: app.id, as: held.as }] : [];
  });
}
