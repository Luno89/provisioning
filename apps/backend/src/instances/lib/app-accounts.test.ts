import { describe, expect, it } from 'vitest';
import type { AppAccounts } from '../../infrastructure/index.js';
import type { AccessRevoked } from '../../platform/index.js';
import { accountWorkFor, type AccountWork, type AppWithAccounts } from './app-accounts.js';

const ODOO: AppAccounts = {
  endSessions: { container: 'odoo', command: ['koala-account', 'end-sessions'] },
  disable: { container: 'odoo', command: ['koala-account', 'disable'] },
  removeForGood: 'none',
};

const apps: AppWithAccounts[] = [
  { id: 'shop', ownerId: 'owner-1', gitappProjectId: 'p1', accounts: ODOO },
  { id: 'books', ownerId: 'owner-1', accounts: ODOO },
  { id: 'films', ownerId: 'owner-1', gitappProjectId: 'p1', accounts: { endSessions: 'edge', disable: 'none', removeForGood: 'none' } },
];

const commandOf = (work: AccountWork): string => ('command' in work ? `${work.deploymentId} ${work.command[1]}` : `${work.deploymentId} ${work.api}`);

const PHOTOS: AppWithAccounts = { id: 'photos', ownerId: 'owner-1', accounts: { endSessions: { backChannelPath: '/api/oauth/backchannel-logout' }, disable: 'none', removeForGood: 'api' } };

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
    const chat: AppWithAccounts = { id: 'chat', ownerId: 'owner-1', accounts: { endSessions: { backChannelPath: '/oauth/backchannel-logout' }, disable: 'none', removeForGood: 'none' } };
    expect(accountWorkFor(event({ because: 'signed-out-everywhere' }), [chat])).toEqual([]);
    expect(accountWorkFor(event({ because: 'app-role-lowered', appId: 'chat' }), [chat])).toEqual([]);
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'chat' }), [chat])).toEqual([]);
  });

  it('keeps someone\'s account, data and all, in an app that has no way to disable it when they are removed from it, root ending their sessions there', () => {
    expect(accountWorkFor(event({ because: 'removed-from-app', appId: 'photos' }), [PHOTOS])).toEqual([]);
    expect(accountWorkFor(event({ because: 'removed-from-project', projectId: 'p1' }), [{ ...PHOTOS, gitappProjectId: 'p1' }])).toEqual([]);
  });

  it('deletes someone\'s account through the app\'s own API in an app that can, once their account is removed for good, but never the app owner\'s own', () => {
    expect(accountWorkFor(event({ because: 'account-removed' }), [PHOTOS, ...apps]).map(commandOf)).toEqual([
      'photos remove-for-good', 'shop disable', 'shop end-sessions', 'books disable', 'books end-sessions',
    ]);
    expect(accountWorkFor(event({ because: 'account-removed' }), [PHOTOS])).toEqual([{ deploymentId: 'photos', api: 'remove-for-good', personId: 'cy' }]);
    expect(accountWorkFor(event({ personId: 'owner-1', because: 'account-removed' }), [PHOTOS])).toEqual([]);
  });
});
