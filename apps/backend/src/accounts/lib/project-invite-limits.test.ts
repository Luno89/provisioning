import { describe, expect, it } from 'vitest';
import type { InviteMetadata } from '../../platform/index.js';
import { accountsMadeBy, DEFAULT_INVITE_LIMITS, projectInviteRefusal } from './project-invite-limits.js';

const now = new Date('2026-12-18T12:00:00.000Z');
const project = { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', role: 'collaborator' as const };

const invite = (id: string, over: Partial<InviteMetadata> = {}): InviteMetadata => ({
  id, createdBy: 'ann', createdAt: '2026-12-18T08:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z', email: `${id}@example.com`, project, ...over,
});

const ann = { id: 'ann', operator: false };

describe('what a person\'s project invites count against', () => {
  it('counts every invite still waiting, whether or not its address has an account, and those accepted that made one', () => {
    expect(accountsMadeBy([
      invite('waiting'),
      invite('made', { usedBy: 'cy', makesAccount: true }),
      invite('joined', { usedBy: 'bo', makesAccount: false }),
      invite('expired', { expiresAt: '2026-12-01T00:00:00.000Z' }),
      invite('withdrawn', { withdrawnAt: '2026-12-18T09:00:00.000Z' }),
      invite('theirs', { createdBy: 'bo' }),
    ], 'ann', now)).toBe(2);
  });

  it('counts an app\'s invites as a project\'s, waiting or sent within the hour', () => {
    const books = { instanceId: 'inst-ann', app: 'odoo-2', name: 'Books', as: 'user' };
    const apps = [
      invite('w', { project: undefined, app: books, createdAt: '2026-12-18T11:30:00.000Z' }),
      invite('m', { project: undefined, app: books, createdAt: '2026-12-18T11:30:00.000Z', usedBy: 'cy', makesAccount: true }),
    ];
    expect(accountsMadeBy(apps, 'ann', now)).toBe(2);
    expect(projectInviteRefusal(apps, ann, { accounts: 10, perHour: 2 }, now)).toBe('You have sent 2 project invites in the last hour, the most an hour allows; try again in 30 minutes.');
  });

  it('refuses one more invite once what counts reaches the allowance, the same for any address', () => {
    const invites = [invite('a'), invite('b')];
    const limits = { ...DEFAULT_INVITE_LIMITS, accounts: 2 };
    expect(projectInviteRefusal(invites, ann, limits, now)).toBe('Your project invites have brought 2 new people to Koala, as many as you may (2); an admin can raise it, or withdraw an invite still waiting.');
    expect(projectInviteRefusal(invites, { ...ann, inviteAccounts: 3 }, limits, now)).toBeUndefined();
    expect(projectInviteRefusal([invite('a')], ann, limits, now)).toBeUndefined();
  });

  it('refuses more invites in an hour than an hour allows, saying when the next may go', () => {
    const sent = Array.from({ length: 3 }, (_, n) => invite(`s${n}`, { createdAt: `2026-12-18T11:${String(10 + n).padStart(2, '0')}:00.000Z`, usedBy: 'x', makesAccount: false }));
    expect(projectInviteRefusal(sent, ann, { accounts: 10, perHour: 3 }, now)).toBe('You have sent 3 project invites in the last hour, the most an hour allows; try again in 10 minutes.');
    expect(projectInviteRefusal(sent, ann, { accounts: 10, perHour: 4 }, now)).toBeUndefined();
  });

  it('holds the operator to no limit', () => {
    expect(projectInviteRefusal([invite('a')], { ...ann, operator: true }, { accounts: 0, perHour: 1 }, now)).toBeUndefined();
  });

  it('counts the accounts the hub\'s old invites made, and none still waiting, since they can no longer be accepted', () => {
    const hub = { name: 'Shop', role: 'client', join: 'j' };
    expect(accountsMadeBy([invite('hub-made', { project: hub, usedBy: 'cy', makesAccount: true }), invite('hub-waiting', { project: hub, makesAccount: true })], 'ann', now)).toBe(1);
  });
});
