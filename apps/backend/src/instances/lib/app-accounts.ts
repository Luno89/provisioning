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

export class CannotBeDone extends Error {}

export class KeepsItsOwnLogin extends CannotBeDone {}

export const commandIsMissing = (why: string): boolean =>
  !why.includes('only a limited number of commands are available')
  && /executable file not found|exit code 127\b|Command "[^"]+" is not defined|There are no commands defined in the "[^"]+" namespace/.test(why);

export type AccountWork =
  | { deploymentId: string; container: string; command: string[] }
  | { deploymentId: string; api: AppApiWork; personId: string };

const wayTo = (app: AppWithAccounts, step: AppApiWork): AccountCommand | 'api' | undefined => {
  const { endSessions, disable, removeForGood } = app.accounts;
  if (step === 'end-sessions') return endSessions === 'api' ? 'api' : sessionCommandOf(endSessions);
  const way = step === 'disable' ? disable : removeForGood;
  return way === 'none' ? undefined : way;
};

const takes = (app: AppWithAccounts, step: AppApiWork): boolean => wayTo(app, step) !== undefined;

export function workOf(app: AppWithAccounts, step: AppApiWork, personId: string): AccountWork {
  const way = wayTo(app, step);
  return typeof way === 'object'
    ? { deploymentId: app.id, container: way.container, command: [...way.command, personId] }
    : { deploymentId: app.id, api: step, personId };
}

const stepsAsked = (event: AccessRevoked, app: AppWithAccounts): AppApiWork[] => {
  const owns = app.ownerId === event.personId;
  const closing: AppApiWork[] = owns ? [] : ['disable', 'end-sessions'];
  switch (event.because) {
    case 'removed-from-project':
      return event.left || app.gitappProjectId === event.projectId ? closing : [];
    case 'removed-from-app':
      return event.left || app.id === event.appId ? closing : [];
    case 'account-removed':
      if (owns) return ['end-sessions'];
      return takes(app, 'remove-for-good') ? ['remove-for-good'] : closing;
    case 'signed-out-everywhere':
    case 'password-or-2fa':
      return ['end-sessions'];
    case 'app-role-lowered':
      return app.id === event.appId ? ['end-sessions'] : [];
    case 'role-narrowed':
      return [];
  }
};

export const stepsFor = (event: AccessRevoked, app: AppWithAccounts): AppApiWork[] => stepsAsked(event, app).filter((step) => takes(app, step));

export interface PersonWithClaims {
  sub: string;
  claims: readonly Claim[];
}

export interface Admission {
  deploymentId: string;
  as: string;
}

const sharedAs = (person: PersonWithClaims, app: AppWithAccounts): string | undefined =>
  person.claims.find((claim): claim is Extract<Claim, { role: 'app' }> => claim.role === 'app' && claim.app === app.id)?.as;

export const roleIn = (person: PersonWithClaims, app: AppWithAccounts, admin: string): string | undefined =>
  (app.ownerId === person.sub ? admin : sharedAs(person, app));

export function admissionsFor(person: PersonWithClaims, apps: readonly AppWithAccounts[], adminOf: (app: AppWithAccounts) => string): Admission[] {
  return apps.filter((app) => app.accounts.admit === 'api').flatMap((app) => {
    const as = roleIn(person, app, adminOf(app));
    return as === undefined ? [] : [{ deploymentId: app.id, as }];
  });
}

export const reachesApp = (person: PersonWithClaims, app: AppWithAccounts): boolean =>
  app.ownerId === person.sub || sharedAs(person, app) !== undefined
  || person.claims.some((claim) => claim.role === 'collaborator' && app.gitappProjectId !== undefined && claim.project === app.gitappProjectId);
