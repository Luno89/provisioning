import axios from 'axios';
import { afterEach, describe, expect, it } from 'vitest';
import { mountRouter, TEST_USER, type Harness } from '../../platform/routes/test-harness.js';
import { InstanceService } from '../../instances/services/InstanceService.js';
import { SecurityEvents } from '../../accounts/index.js';
import { MachineAccounts } from '../services/MachineAccounts.js';
import { KoalaInstalls } from '../services/KoalaInstalls.js';
import { koalaOfOwner } from '../wiring/machines.js';
import { myMachinesRouter } from './my-machines.js';
import { testInstanceClients } from '../../instances/testing/placed-koala.js';
import { machineClientsAt } from '../../instances/testing/registration-code.js';

const sites: Harness[] = [];
afterEach(async () => { for (const site of sites.splice(0)) await site.close(); });

let started: string[] = [];

async function root(): Promise<{ site: Harness; accounts: MachineAccounts }> {
  started = [];
  let accounts: MachineAccounts | undefined;
  const site = await mountRouter({
    prefix: '/api/my-machines',
    db: 'own',
    router: (db) => {
      const instances = new InstanceService(db, { rootUrl: 'http://root.test', rootPublicKeys: () => ['PEM'], ...testInstanceClients, meshLoginServer: 'https://mesh.test', registry: '100.64.0.1:5001', imageTag: 'v1', domain: '' });
      accounts = new MachineAccounts({
        store: db.machines, security: new SecurityEvents({ store: db.accounts }), clients: machineClientsAt(db), settings: { url: 'http://root.test', meshLoginServer: 'https://mesh.test' },
        mesh: { createPreAuthKey: async () => ({ key: 'k' }), removeNode: async () => undefined, meshAddresses: async () => ['100.64.0.7'] },
        koala: { of: async () => undefined, machineAddress: (machine) => instances.machineAddress(machine) }, followers: { joined: async () => undefined, removed: async () => undefined, changed: async () => undefined },
        toOwner: { machinesChanged: () => undefined },
        toMachines: { removed: () => false, koala: () => false, online: () => false },
        installs: new KoalaInstalls({
          devices: () => db.machines.getLocalAgentDevices(),
          callers: machineClientsAt(db),
          places: () => instances,
          workflows: { start: async (installId) => { started.push(installId); }, progress: async () => undefined, setup: async () => undefined, reconnected: async () => undefined, cancel: async () => undefined },
          toMachines: { placeKoala: async () => false, stopKoala: () => false },
          toOwner: { installChanged: () => undefined },
          whereKoala: { tell: async () => undefined },
        }),
      });
      return myMachinesRouter({ accounts, koalaOf: koalaOfOwner(db) });
    },
  });
  sites.push(site);
  return { site, accounts: accounts! };
}

describe('a person\'s machines on root\'s own page', () => {
  it('adds a machine that asks for their Koala, lists it, and starts putting Koala on it once it is on the mesh, to ask of it once it connects', async () => {
    const { site, accounts } = await root();
    const made = (await axios.post(site.url('/api/my-machines/join-code'), { koalaName: 'bobby' })).data as { code: string; command: string };
    expect(made.command).toBe(`curl -fsSL http://root.test/machine.sh | sh -s -- ${made.code}`);
    const joined = await accounts.join(made.code, { hostname: 'desk', rootDir: '/home/me/koala' });
    if (!joined.ok) throw new Error(joined.error);
    const id = joined.value.deviceId;
    expect((await axios.get(site.url('/api/my-machines'))).data).toEqual({ koala: null, joins: [], machines: [expect.objectContaining({ id, name: 'desk', online: false, koalaWanted: true, holdsKoala: false })] });
    await accounts.recordMeshIp(id, '100.64.0.7');
    expect((await axios.post(site.url(`/api/my-machines/${id}/koala`), {})).data).toEqual({ placing: true });
    expect(started).toHaveLength(1);
    expect((await axios.get(site.url('/api/my-machines'))).data).toMatchObject({ koala: { machineId: id, status: 'joined', install: { id: started[0], machineId: id, state: 'asked' } }, machines: [{ holdsKoala: true, koalaWanted: false }] });
    expect((await site.db.instances.getInstances(TEST_USER.id))[0]).toMatchObject({ name: 'bobby', machine: 'desk' });
  });

  it('removes the Koala at root with the machine that holds it, so My Machines shows neither and the person can put Koala on a machine again', async () => {
    const { site, accounts } = await root();
    const made = (await axios.post(site.url('/api/my-machines/join-code'), { koalaName: 'bobby' })).data as { code: string };
    const joined = await accounts.join(made.code, { hostname: 'desk', rootDir: '/home/me/koala' });
    if (!joined.ok) throw new Error(joined.error);
    const id = joined.value.deviceId;
    await accounts.recordMeshIp(id, '100.64.0.7');
    await axios.post(site.url(`/api/my-machines/${id}/koala`), {});
    const [koala] = await site.db.instances.getInstances(TEST_USER.id);
    await site.db.instances.updateInstall(koala!.id, started[0]!, { 'install.state': 'ready', status: 'ready', url: 'http://100.64.0.7:30320' });
    expect((await axios.delete(site.url(`/api/my-machines/${id}`))).data).toEqual({ removed: true });
    expect((await axios.get(site.url('/api/my-machines'))).data).toEqual({ koala: null, joins: [], machines: [] });
    expect(await site.db.instances.getInstances(TEST_USER.id)).toEqual([]);
  });

  it('refuses a machine that is not the person\'s', async () => {
    const { site } = await root();
    const answer = await axios.post(site.url('/api/my-machines/nope/koala'), {}, { validateStatus: () => true });
    expect(answer).toMatchObject({ status: 404, data: { error: 'no such machine on your account' } });
  });
});
