import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ClusterAccess } from '../infrastructure/index.js';
import { EVERYTHING_AT_A_KOALA, koalaOf, koalaWithPeople, whatPointsAt } from '../instances/testing/koala-removal.js';
import type { Database, DependencyReporter, HostWorkerSettings } from '../platform/index.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { testKeys } from '../platform/testing/keys.js';
import { giveHostActivities } from './host-settings.js';

const opened = vi.hoisted(() => ({ db: undefined as Database | undefined, closed: 0 }));

vi.mock('../platform/index.js', async (actual) => ({
  ...(await actual<typeof import('../platform/index.js')>()),
  createDatabase: () => ({ ...opened.db!, init: async () => undefined, close: async () => { opened.closed += 1; } }),
}));

const { RootRemovalRecordsActivity } = await import('./RootRemovalActivities.js');

beforeEach(() => {
  opened.db = memoryDatabase();
  opened.closed = 0;
  giveHostActivities({ mongo: { uri: 'mongodb://root-mongo', dbName: 'koala' }, keys: testKeys('root-removal') } as unknown as HostWorkerSettings, mock<ClusterAccess>(), mock<DependencyReporter>());
});

const signedUp = (id: string) => opened.db!.accounts.saveUser({ id, email: `${id}@root.test`, twoFactorEnabled: false, createdAt: '2026-10-01T00:00:00Z', emailVerified: true });

describe('what removing an account takes with it at root', () => {
  it('counts together what went with each of the person\'s Koalas and with the account itself, and leaves another person\'s alone', async () => {
    const db = opened.db!;
    await signedUp('hal');
    await signedUp('ann');
    await koalaWithPeople(db, 'hal');
    await koalaWithPeople(db, 'ann');
    await db.instances.saveInstance({ id: 'hals-other', ownerId: 'hal', url: '', createdAt: 't', updatedAt: 't' });
    await db.accounts.saveInvite({ id: 'to-hal', codeHash: 'to-hal', createdBy: 'ann', createdAt: 't', expiresAt: '2099-01-01T00:00:00.000Z', email: 'hal@root.test', app: { instanceId: koalaOf('ann'), app: 'dep-shop', name: 'shop', as: 'user' } });
    expect(await db.accounts.joinByInvite('to-hal', 'hal', 't')).toBe(true);

    expect(await RootRemovalRecordsActivity({ ownerId: 'hal' })).toMatchObject({ ...EVERYTHING_AT_A_KOALA, instances: 2, shares: 2, users: 1 });

    expect(await db.accounts.getUserById('hal')).toBeUndefined();
    expect(await db.instances.getInstances('hal')).toEqual([]);
    expect(await whatPointsAt(db, 'hal')).toEqual({});
    expect(await db.accounts.getUserById('ann')).toMatchObject({ email: 'ann@root.test' });
    expect(await whatPointsAt(db, 'ann')).toEqual({ ...EVERYTHING_AT_A_KOALA, invites: 3 });
    expect(opened.closed).toBe(1);
  });
});
