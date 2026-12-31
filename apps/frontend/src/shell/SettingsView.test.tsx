import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsSection } from '../features/platform';

const allowed = new Set<string>();

vi.mock('../features/platform', async () => ({
  ...(await import('../features/platform/lib/settings-address')),
  useCan: () => (action: string) => allowed.has(action),
  useShellStore: (pick: (state: { user: { id: string; email: string; twoFactorEnabled: boolean } }) => unknown) =>
    pick({ user: { id: 'u1', email: 'person@example.com', twoFactorEnabled: false } }),
}));
vi.mock('../features/accounts', () => ({
  ChangePassword: () => <div>Password</div>,
  TwoFactorSettings: () => <div>Two-factor</div>,
  DeleteAccount: () => <div>Delete account</div>,
  People: () => <div>Accounts</div>,
  Invites: () => <div>Invites</div>,
  InstanceAddresses: () => <div>Addresses</div>,
  Notifications: () => <div>Notifications</div>,
  OtherSessions: () => <div>Other sessions</div>,
  SignedInSessions: () => <div>Signed-in sessions</div>,
  Security: () => <div>Security</div>,
}));
vi.mock('../features/projects', () => ({
  KoalaPeople: () => <div>People of this Koala</div>,
  CollaboratorSignIns: () => <div>Their sign-ins</div>,
}));
vi.mock('../features/instances', () => ({
  InstanceUpdates: () => <div>Updates</div>,
  InstanceWatch: () => <div>Watch</div>,
}));
vi.mock('../features/files', () => ({ OwnFiles: () => <div>Files</div> }));
vi.mock('../features/infrastructure', () => ({
  GoogleDriveCard: () => <div>Backups</div>,
  CloudAccounts: () => <div>Cloud keys</div>,
  DriveConnection: () => <div>Drive connection</div>,
  KoalaSection: () => <div>Koala's own numbers</div>,
  ProvisioningCard: () => <div>Set up again</div>,
}));
vi.mock('../features/models', () => ({ ModelProviders: ({ title }: { title: string }) => <div>{title}</div> }));
vi.mock('../features/monitoring', () => ({ AlertsWatched: () => <div>Rules and history</div> }));
vi.mock('../features/machines', () => ({ KoalaMachine: () => <div>Where it runs</div> }));

import SettingsView from './SettingsView';

const show = (section: SettingsSection = 'you') => render(<SettingsView section={section} />);

const shown = (texts: readonly string[]) => { for (const text of texts) expect(screen.getByText(text), text).toBeTruthy(); };
const hidden = (texts: readonly string[]) => { for (const text of texts) expect(screen.queryByText(text), text).toBeNull(); };

describe('Settings, in sections', () => {
  beforeEach(() => allowed.clear());

  it('is a page headed Settings whose sections are links, the open one marked', () => {
    allowed.add('use');
    show('connections');
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    const sections = within(screen.getByRole('navigation', { name: 'Settings' })).getAllByRole('link');
    expect(sections.map((link) => [link.textContent, link.getAttribute('href'), link.getAttribute('aria-current')])).toEqual([
      ['You', '#/settings', null],
      ['This Koala', '#/settings/koala', null],
      ['Connections', '#/settings/connections', 'page'],
      ['Alerts', '#/settings/alerts', null],
      ['Files and backups', '#/settings/files', null],
    ]);
  });

  it('opens on You: the account, its password, two-step sign-in, where it is signed in, its security, and deleting it', () => {
    show();
    expect(screen.getByText('person@example.com')).toBeTruthy();
    expect(screen.getByText('u1')).toBeTruthy();
    shown(['Password', 'Two-factor', 'Signed-in sessions', 'Other sessions', 'Security', 'Delete account']);
    hidden(['Notifications', 'Files', 'Backups', 'Addresses', 'Their sign-ins']);
  });

  it('offers someone who only works on projects themselves, how they are told and their files, and nothing of the Koala', () => {
    show('alerts');
    expect(within(screen.getByRole('navigation', { name: 'Settings' })).getAllByRole('link').map((link) => link.textContent)).toEqual(['You', 'Alerts', 'Files and backups']);
    shown(['Notifications', 'Watch']);
    hidden(['Rules and history']);
  });

  it('keeps This Koala\'s addresses and updates for who may change them, beside its own numbers, setting it up again and where it runs', () => {
    allowed.add('use');
    const { unmount } = show('koala');
    shown(['Koala\'s own numbers', 'Set up again', 'Where it runs']);
    hidden(['Addresses', 'Updates']);
    unmount();
    allowed.add('change-instance-settings');
    show('koala');
    shown(['Addresses', 'Updates', 'Koala\'s own numbers', 'Set up again', 'Where it runs']);
  });

  it('shows under People the people of this Koala to who may let them in, and accounts and invites only to who manages accounts', () => {
    allowed.add('manage-people');
    const { unmount } = show('people');
    shown(['People of this Koala']);
    hidden(['Accounts', 'Invites']);
    unmount();
    allowed.add('manage-accounts');
    show('people');
    shown(['People of this Koala', 'Accounts', 'Invites']);
  });

  it('shows everyone their own security, and the sign-ins of the people here only to who manages them', () => {
    const { unmount } = show();
    shown(['Security']);
    unmount();
    const { unmount: closed } = show('people');
    hidden(['Their sign-ins']);
    closed();
    allowed.add('manage-people');
    show('people');
    shown(['Their sign-ins']);
  });

  it('holds every key under Connections: the model providers, the cloud keys, and Google Drive for the operator', () => {
    allowed.add('use');
    const { unmount } = show('connections');
    shown(['Model providers', 'Cloud keys']);
    hidden(['Drive connection']);
    unmount();
    allowed.add('administer');
    show('connections');
    shown(['Model providers', 'Cloud keys', 'Drive connection']);
  });

  it('says under Alerts how the person is told, and what Koala watches and told them to who uses this Koala', () => {
    allowed.add('use');
    show('alerts');
    shown(['Notifications', 'Watch', 'Rules and history']);
  });

  it('hides backups from someone who may not administer, and shows them to the operator beside their files', () => {
    const { unmount } = show('files');
    shown(['Files']);
    hidden(['Backups']);
    unmount();
    allowed.add('administer');
    show('files');
    shown(['Files', 'Backups']);
  });
});
