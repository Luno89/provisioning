import { describe, expect, it } from 'vitest';
import { testDatabase } from '../../platform/lib/test-database.js';
import { inviteLimitsWorld } from '../testing/invite-limits-world.js';

const setUp = async () => inviteLimitsWorld(await testDatabase());

describe('how many people a person\'s project invites may bring to Koala', () => {
  it('starts at ten accounts and twenty invites an hour, and lists everyone but admins and check spaces with what their invites made', async () => {
    const { service } = await setUp();
    expect(await service.overview()).toEqual({ accounts: 10, perHour: 20, people: [{ id: 'ann', email: 'ann@example.com', made: 1 }] });
  });

  it('lets an admin change the defaults, refusing what is not a whole number', async () => {
    const { service } = await setUp();
    expect(await service.setLimits({ accounts: 3 })).toEqual({ ok: true, value: { accounts: 3, perHour: 20 } });
    expect(await service.setLimits({ perHour: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(await service.setLimits({ accounts: 1.5 })).toMatchObject({ ok: false, status: 400 });
    expect(await service.limits()).toEqual({ accounts: 3, perHour: 20 });
  });

  it('gives one person an allowance of their own, and takes it away again', async () => {
    const { db, service } = await setUp();
    expect(await service.setOwn('ann', 25)).toEqual({ ok: true, value: { id: 'ann', email: 'ann@example.com', made: 1, own: 25 } });
    expect((await db.accounts.getUserById('ann'))?.inviteAccounts).toBe(25);
    expect(await service.setOwn('ann', null)).toEqual({ ok: true, value: { id: 'ann', email: 'ann@example.com', made: 1 } });
    expect((await db.accounts.getUserById('ann'))?.inviteAccounts).toBeUndefined();
    expect(await service.setOwn('nobody', 3)).toMatchObject({ ok: false, status: 404 });
    expect(await service.setOwn('space-1', 3)).toMatchObject({ ok: false, status: 404 });
    expect(await service.setOwn('ann', -1)).toMatchObject({ ok: false, status: 400 });
    expect(await service.setOwn('ann', undefined)).toMatchObject({ ok: false, status: 400 });
  });
});
