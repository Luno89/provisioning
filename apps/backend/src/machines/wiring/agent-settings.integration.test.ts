import { describe, expect, it } from 'vitest';
import { testKeys } from '../../platform/testing/keys.js';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import { machineSignInKey } from '../../instances/testing/registration-code.js';
import { agentAccess, closedAfterEach, connectedSocket, onlineMachines, servedAgentSockets } from '../testing/wiring-world.js';

const fresh = await emptiedEachTime();
const keys = testKeys('agent-settings-secret');
const closers = closedAfterEach();

describe('a machine\'s agent asking for its coding agents\' settings', () => {
  it('hears its settings, and hears why when they cannot be read', async () => {
    const db = await fresh();
    await db.machines.saveLocalAgentDevice({ id: 'desk', ownerId: 'owner-1', name: 'desk', rootDir: '/home/person/koala', createdAt: new Date().toISOString(), signIn: machineSignInKey(), agentSignIns: { gemini: 'api-key' }, hiddenFolders: ['~/clients'] });
    const access = await agentAccess(db);
    let reading = true;
    const store: typeof db.machines = Object.assign(Object.create(db.machines) as typeof db.machines, {
      getLocalAgentDevices: async () => {
        if (!reading) throw new Error('the database is not answering');
        return db.machines.getLocalAgentDevices();
      },
    });
    const koala = await servedAgentSockets({ db, payloadKey: keys.payload, dataKey: keys.data, machines: onlineMachines(store), machineTokens: access.machineTokens });
    closers.push(koala.close);
    const socket = await connectedSocket(`${koala.url}/agent`, closers, { token: await access.token('desk') });
    expect(await socket.emitWithAck('agents:settings', {})).toEqual({ manual: [], signIns: { gemini: 'api-key' }, hiddenFolders: ['~/clients'] });
    reading = false;
    expect(await socket.emitWithAck('agents:settings', {})).toEqual({ error: 'the database is not answering' });
  });
});
