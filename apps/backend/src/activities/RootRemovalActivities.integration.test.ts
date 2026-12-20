import { beforeAll, describe, expect, it } from 'vitest';
import { RootRemovalInstanceActivity, RootRemovalMachinesActivity, RootRemovalRecordsActivity } from './RootRemovalActivities.js';
import { setupRootHostActivities } from './testing/root-host-setup.js';
import { EVERYTHING_AT_A_KOALA, koalaWithPeople, whatPointsAt } from '../instances/testing/koala-removal.js';

let db: Awaited<ReturnType<typeof setupRootHostActivities>>;

beforeAll(async () => {
  db = await setupRootHostActivities('root-removal-host');
});

const instance = (ownerId: string, over: Record<string, unknown>) => ({ id: `inst-${ownerId}`, ownerId, url: '', createdAt: 't', updatedAt: 't', credentialHash: 'h', ...over }) as never;

describe('removing an account on root, as root\'s host worker runs it on root\'s Mongo', () => {
  it('names the install of Koala on the person\'s machine still under way, which the removal stops first', async () => {
    await db.instances.saveInstance(instance('bo', { machineId: 'desk', install: { id: 'install-bo', machineId: 'desk', state: 'installing', at: 't' } }));
    await db.instances.saveInstance(instance('cy', { machineId: 'desk', install: { id: 'install-cy', machineId: 'desk', state: 'ready', at: 't' } }));

    expect(await RootRemovalInstanceActivity({ ownerId: 'bo' })).toEqual({ installId: 'install-bo' });
    expect(await RootRemovalInstanceActivity({ ownerId: 'nobody' })).toEqual({});
  });

  it('names the person\'s own Koala that serves them, whose removal of its owner root waits for, and no Koala that never served', async () => {
    await db.instances.saveInstance(instance('cy', { machineId: 'desk', install: { id: 'install-cy', machineId: 'desk', state: 'ready', at: 't' } }));
    await db.instances.saveInstance(instance('fay', { status: 'waiting' }));

    expect(await RootRemovalInstanceActivity({ ownerId: 'cy' })).toEqual({ koala: 'inst-cy' });
    expect(await RootRemovalInstanceActivity({ ownerId: 'fay' })).toEqual({});
  });

  it('marks each of the person\'s machines for its uninstall and names them, and no one else\'s', async () => {
    await db.machines.saveLocalAgentDevice({ id: 'eve-desk', ownerId: 'eve', name: 'Desk', rootDir: '/home/eve/koala', createdAt: 't' });
    await db.machines.saveLocalAgentDevice({ id: 'gus-desk', ownerId: 'gus', name: 'Gus desk', rootDir: '/home/gus/koala', createdAt: 't' });

    expect(await RootRemovalMachinesActivity({ ownerId: 'eve' })).toEqual([{ id: 'eve-desk', name: 'Desk' }]);
    const devices = await db.machines.getLocalAgentDevices();
    expect(devices.find((device) => device.id === 'eve-desk')?.removal?.startedAt).toEqual(expect.any(String));
    expect(devices.find((device) => device.id === 'gus-desk')?.removal).toBeUndefined();
  });

  it('removes what the person owns on root, their account last, and says how many of each it removed', async () => {
    await db.accounts.saveUser({ id: 'dee', email: 'dee@root.test', createdAt: '2026-10-01T00:00:00Z' } as never);
    await db.instances.saveInstance(instance('dee', {}));

    const removed = await RootRemovalRecordsActivity({ ownerId: 'dee' });

    expect(removed).toMatchObject({ instances: 1, users: 1 });
    expect(await db.accounts.getUserById('dee')).toBeUndefined();
    expect(await db.instances.getInstances('dee')).toEqual([]);
  });

  it('removes with the person their Koala and everything at root that points at it, others\' shares and invites to it included', async () => {
    await db.accounts.saveUser({ id: 'hal', email: 'hal@root.test', createdAt: '2026-10-01T00:00:00Z' } as never);
    await koalaWithPeople(db, 'hal');

    expect(await RootRemovalRecordsActivity({ ownerId: 'hal' })).toMatchObject({ ...EVERYTHING_AT_A_KOALA, users: 1 });
    expect(await whatPointsAt(db, 'hal')).toEqual({});
  });
});
