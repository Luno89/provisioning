import { describe, expect, it } from 'vitest';
import type { ProvisioningRecord } from './provisioning.js';
import { appWaitsFor, machinesOffline, setupWaitsFor } from './machine-waits.js';

const offline = machinesOffline([
  { id: 'machine-desk', name: 'desk', provider: 'machine', status: 'offline' },
  { id: 'machine-nas', name: 'nas', provider: 'machine', status: 'healthy' },
  { id: 'machine-lab', name: 'lab', provider: 'machine', status: 'stopped' },
]);

describe('what waits for a machine to come online', () => {
  it('an app deploying or being removed on an offline machine waits for it by name, and nothing else does', () => {
    expect(appWaitsFor({ clusterId: 'machine-desk', status: 'deploying' }, offline)).toEqual({ machine: 'desk' });
    expect(appWaitsFor({ clusterId: 'machine-desk', status: 'destroying' }, offline)).toEqual({ machine: 'desk' });
    expect(appWaitsFor({ clusterId: 'machine-desk', status: 'running' }, offline)).toBeUndefined();
    expect(appWaitsFor({ clusterId: 'machine-desk', status: 'failed' }, offline)).toBeUndefined();
    expect(appWaitsFor({ clusterId: 'machine-nas', status: 'deploying' }, offline)).toBeUndefined();
    expect(appWaitsFor({ clusterId: 'machine-lab', status: 'deploying' }, offline)).toBeUndefined();
  });

  it('a setup still running for an offline machine waits for it by name; one that ended, or Koala\'s own, does not', () => {
    const setup = (state: ProvisioningRecord['state'], target: ProvisioningRecord['target']) => ({ state, target });
    expect(setupWaitsFor(setup('running', { kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: 'desk' }), offline)).toEqual({ machine: 'desk' });
    expect(setupWaitsFor(setup('failed', { kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: 'desk' }), offline)).toBeUndefined();
    expect(setupWaitsFor(setup('running', { kind: 'machine', clusterId: 'machine-nas', machine: 'nas', deviceId: 'nas' }), offline)).toBeUndefined();
    expect(setupWaitsFor(setup('running', { kind: 'koala', clusterId: 'machine-desk' }), offline)).toBeUndefined();
  });
});
