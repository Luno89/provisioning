import { describe, expect, it } from 'vitest';
import type { AppAccounts } from '../../infrastructure/index.js';
import type { AccessRevoked } from '../../platform/index.js';
import { admissionsFor, reachesApp, stepsFor, workOf, type AccountWork, type AppWithAccounts } from './app-accounts.js';

const accountWorkFor = (event: AccessRevoked, all: readonly AppWithAccounts[]): AccountWork[] =>
  all.flatMap((app) => stepsFor(event, app).map((step) => workOf(app, step, event.personId)));

const ODOO: AppAccounts = {
  endSessions: { container: 'odoo', command: ['koala-account', 'end-sessions'] },
  disable: { container: 'odoo', command: ['koala-account', 'disable'] },
  admit: 'at-sign-in',
  removeForGood: 'none',
};

const THROUGH_API: AppAccounts = { endSessions: 'api', disable: 'api', admit: 'api', removeForGood: 'api' };

const apps: AppWithAccounts[] = [
  { id: 'shop', ownerId: 'owner-1', gitappProjectId: 'p1', accounts: ODOO },
  { id: 'books', ownerId: 'owner-1', accounts: ODOO },
  { id: 'films', ownerId: 'owner-1', gitappProjectId: 'p1', accounts: { endSessions: 'edge', disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } },
];

const commandOf = (work: AccountWork): string => ('command' in work ? `${work.deploymentId} ${work.command[1]}` : `${work.deploymentId} ${work.api}`);

const PHOTOS: AppWithAccounts = { id: 'photos', ownerId: 'owner-1', accounts: { endSessions: { backChannelPath: '/api/oauth/backchannel-logout' }, disable: 'none', admit: 'at-sign-in', removeForGood: 'api' } };

const event = (over: Partial<AccessRevoked>): AccessRevoked => ({ personId: 'cy', because: 'signed-out-everywhere', at: '2026-12-20T09:00:00.000Z', ...over });

describe('what a narrowing of someone\'s access does to their accounts in the apps', () => {
  it('disables their account and ends its sessions in each app of the project they were removed from, and nowhere else', () => {
    expect(accountWorkFor(event({ because: 'removed-from-project', projectId: 'p1' }), apps)).toEqual([
      { deploymentId: 'shop', container: 'odoo', command: ['koala-account', 'disable', 'cy'] },
      { deploymentId: 'shop', container: 'odoo', command: ['koala-account', 'end-sessions', 'cy'] },
    ]);
  });

  it('ends their sessions in every app when they sign out everywhere or change their password or two-factor, keeping the account', () => {
    const ended = [
      { deploymentId: 'shop', container: 'odoo', command: ['koala-account', 'end-sessions', 'cy'] },
      { deploymentId: 'books', container: 'odoo', command: ['koala-account', 'end-sessions', 'cy'] },
    ];
    expect(accountWorkFor(event({ because: 'signed-out-everywhere' }), apps)).toEqual(ended);
    expect(accountWorkFor(event({ because: 'password-or-2fa' }), apps)).toEqual(ended);
  });

  it('disables their account in every app when their account is removed, but never the app owner\'s own', () => {
    expect(accountWorkFor(event({ because: 'account-removed' }), apps).map(commandOf)).toEqual([
      'shop disable', 'shop end-sessions', 'books disable', 'books end-sessions',
    ]);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'account-removed' }), apps).map(commandOf)).toEqual(['shop end-sessions', 'books end-sessions']);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'removed-from-project', projectId: 'p1' }), apps)).toEqual([]);
  });

  it('disables their account in every app once they have left the Koala, whichever share\'s removal says so first, but never the app owner\'s own', () => {
    const everywhere = ['shop disable', 'shop end-sessions', 'books disable', 'books end-sessions'];
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'books', left: true }), apps).map(commandOf)).toEqual(everywhere);
    expect(accountWorkFor(event({ because: 'removed-from-project', projectId: 'elsewhere', left: true }), apps).map(commandOf)).toEqual(everywhere);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'removed-from-app', appId: 'books', left: true }), apps)).toEqual([]);
  });

  it('asks nothing of an app Koala has no way into', () => {
    expect(stepsFor(event({ because: 'account-removed' }), apps[2]!)).toEqual([]);
  });

  it('leaves the apps alone when only what their project role lets them do on the Koala narrowed', () => {
    expect(accountWorkFor(event({ because: 'role-narrowed', projectId: 'p1' }), apps)).toEqual([]);
  });

  it('disables their account and ends its sessions in the one app no longer shared with them, but never the app owner\'s own', () => {
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'books' }), apps)).toEqual([
      { deploymentId: 'books', container: 'odoo', command: ['koala-account', 'disable', 'cy'] },
      { deploymentId: 'books', container: 'odoo', command: ['koala-account', 'end-sessions', 'cy'] },
    ]);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'removed-from-app', appId: 'books' }), apps)).toEqual([]);
  });

  it('ends their sessions in the one app where their role was lowered, keeping the account', () => {
    expect(accountWorkFor(event({ because: 'app-role-lowered', appId: 'shop' }), apps)).toEqual([
      { deploymentId: 'shop', container: 'odoo', command: ['koala-account', 'end-sessions', 'cy'] },
    ]);
  });

  it('runs nothing to end the sessions of an app that hears root\'s back-channel logout, since root ends them there itself', () => {
    const chat: AppWithAccounts = { id: 'chat', ownerId: 'owner-1', accounts: { endSessions: { backChannelPath: '/oauth/backchannel-logout' }, disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } };
    expect(accountWorkFor(event({ because: 'signed-out-everywhere' }), [chat])).toEqual([]);
    expect(accountWorkFor(event({ because: 'app-role-lowered', appId: 'chat' }), [chat])).toEqual([]);
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'chat' }), [chat])).toEqual([]);
  });

  it('keeps someone\'s account, data and all, in an app that has no way to disable it when they are removed from it, root ending their sessions there', () => {
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'photos' }), [PHOTOS])).toEqual([]);
    expect(accountWorkFor(event({ because: 'removed-from-project', projectId: 'p1' }), [{ ...PHOTOS, gitappProjectId: 'p1' }])).toEqual([]);
  });

  it('runs the command that ends the tokens root\'s back-channel logout does not reach, on every narrowing of someone other than the owner, keeping their account', () => {
    const tokens = { container: 'nextcloud', command: ['occ', 'user:auth-tokens:delete'] };
    const cloud: AppWithAccounts = { id: 'cloud', ownerId: 'owner-1', gitappProjectId: 'p1', accounts: { endSessions: { backChannelPath: '/backchannel-logout/koala', tokens }, disable: 'none', admit: 'at-sign-in', removeForGood: 'none' } };
    const ended = [{ deploymentId: 'cloud', container: 'nextcloud', command: ['occ', 'user:auth-tokens:delete', 'cy'] }];
    for (const narrowing of [
      event({ because: 'signed-out-everywhere' }),
      event({ because: 'password-or-2fa' }),
      event({ because: 'app-role-lowered', appId: 'cloud' }),
      event({ because: 'removed-from-app', appId: 'cloud' }),
      event({ because: 'removed-from-project', projectId: 'p1' }),
      event({ because: 'account-removed' }),
    ]) expect(accountWorkFor(narrowing, [cloud])).toEqual(ended);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'removed-from-app', appId: 'cloud' }), [cloud])).toEqual([]);
  });

  it('deletes someone\'s account by a command in the app\'s container once their account is removed for good, but never the app owner\'s own', () => {
    const cloud: AppWithAccounts = {
      id: 'cloud', ownerId: 'owner-1',
      accounts: { endSessions: { backChannelPath: '/backchannel-logout/koala', tokens: { container: 'nextcloud', command: ['occ', 'user:auth-tokens:delete'] } }, disable: 'none', admit: 'at-sign-in', removeForGood: { container: 'nextcloud', command: ['occ', 'user:delete'] } },
    };
    expect(accountWorkFor(event({ because: 'account-removed' }), [cloud])).toEqual([{ deploymentId: 'cloud', container: 'nextcloud', command: ['occ', 'user:delete', 'cy'] }]);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'account-removed' }), [cloud])).toEqual([
      { deploymentId: 'cloud', container: 'nextcloud', command: ['occ', 'user:auth-tokens:delete', 'owner-1'] },
    ]);
  });

  it('deletes someone\'s account through the app\'s own API in an app that can, once their account is removed for good, but never the app owner\'s own', () => {
    expect(accountWorkFor(event({ because: 'account-removed' }), [PHOTOS, ...apps]).map(commandOf)).toEqual([
      'photos remove-for-good', 'shop disable', 'shop end-sessions', 'books disable', 'books end-sessions',
    ]);
    expect(accountWorkFor(event({ because: 'account-removed' }), [PHOTOS])).toEqual([{ deploymentId: 'photos', api: 'remove-for-good', personId: 'cy' }]);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'account-removed' }), [PHOTOS])).toEqual([]);
  });

  it('reaches an app that keeps its accounts behind its own API through that API, for the same narrowings, and removes the account there for good with the person\'s', () => {
    const library: AppWithAccounts = { id: 'library', ownerId: 'owner-1', accounts: THROUGH_API };
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'library' }), [library])).toEqual([
      { deploymentId: 'library', api: 'disable', personId: 'cy' },
      { deploymentId: 'library', api: 'end-sessions', personId: 'cy' },
    ]);
    expect(accountWorkFor(event({ because: 'app-role-lowered', appId: 'library' }), [library])).toEqual([
      { deploymentId: 'library', api: 'end-sessions', personId: 'cy' },
    ]);
    expect(accountWorkFor(event({ because: 'signed-out-everywhere' }), [library])).toEqual([
      { deploymentId: 'library', api: 'end-sessions', personId: 'cy' },
    ]);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'password-or-2fa' }), [library])).toEqual([
      { deploymentId: 'library', api: 'end-sessions', personId: 'owner-1' },
    ]);
    expect(accountWorkFor(event({ because: 'account-removed' }), [library])).toEqual([
      { deploymentId: 'library', api: 'remove-for-good', personId: 'cy' },
    ]);
  });
});

describe('who an app lets back in, and as what, when someone signs in to the Koala or their access changes', () => {
  const library: AppWithAccounts = { id: 'library', ownerId: 'owner-1', accounts: THROUGH_API };
  const shop: AppWithAccounts = { id: 'shop', ownerId: 'owner-1', accounts: ODOO };
  const films: AppWithAccounts = { id: 'films', ownerId: 'owner-2', accounts: THROUGH_API };

  it('lets the owner back into each app of theirs that lets people in through its API, as its admin', () => {
    expect(admissionsFor({ sub: 'owner-1', claims: [{ role: 'person' }] }, [library, shop, films, PHOTOS], () => 'admin')).toEqual([
      { deploymentId: 'library', as: 'admin' },
    ]);
  });

  it('lets someone back into each such app shared with them, with the role their share names, and into nothing else', () => {
    const claims = [{ role: 'person' as const }, { role: 'app' as const, app: 'films', as: 'user' }, { role: 'app' as const, app: 'shop', as: 'admin' }];
    expect(admissionsFor({ sub: 'cy', claims }, [library, shop, films], () => 'admin')).toEqual([
      { deploymentId: 'films', as: 'user' },
    ]);
    expect(admissionsFor({ sub: 'cy', claims: [{ role: 'person' }] }, [library, shop, films], () => 'admin')).toEqual([]);
  });

  it('counts someone as let into an app they own, one shared with them and one of a project they are on, however that app lets people in', () => {
    const onProject: AppWithAccounts = { ...shop, gitappProjectId: 'p1' };
    expect(reachesApp({ sub: 'owner-1', claims: [] }, shop)).toBe(true);
    expect(reachesApp({ sub: 'cy', claims: [{ role: 'app', app: 'shop', as: 'user' }] }, shop)).toBe(true);
    expect(reachesApp({ sub: 'cy', claims: [{ role: 'collaborator', project: 'p1' }] }, onProject)).toBe(true);
    expect(reachesApp({ sub: 'cy', claims: [{ role: 'collaborator', project: 'p2' }, { role: 'app', app: 'films', as: 'user' }] }, onProject)).toBe(false);
    expect(reachesApp({ sub: 'cy', claims: [{ role: 'collaborator', project: 'p1' }] }, shop)).toBe(false);
  });
});
