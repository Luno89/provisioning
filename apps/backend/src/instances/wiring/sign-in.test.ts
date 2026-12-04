import { describe, expect, it } from 'vitest';
import type { LocalAgentDeviceMetadata } from '../../platform/index.js';
import { machineTokensCheckedBy, type MeshAddressCheck } from './sign-in.js';

const desk = { id: 'dev-1', name: 'desk' } as LocalAgentDeviceMetadata;

describe('a machine given its token by root', () => {
  it('has its mesh address checked by root\'s machine accounts, once they are there', async () => {
    const checked: string[] = [];
    let accounts: MeshAddressCheck | undefined;
    const tokens = machineTokensCheckedBy(() => accounts);
    accounts = { checkMeshAddress: async (machine) => { checked.push(machine.name); } };
    await tokens.issued(desk);
    expect(checked).toEqual(['desk']);
  });

  it('is refused the check, saying why, on a root that keeps no machines\' accounts', async () => {
    await expect(machineTokensCheckedBy(() => undefined).issued(desk)).rejects.toThrow('this root keeps no machines\' accounts, so it checks no machine\'s mesh address');
  });

  it('fails with what the check found', async () => {
    const tokens = machineTokensCheckedBy(() => ({ checkMeshAddress: async () => { throw new Error('desk has no mesh address yet'); } }));
    await expect(tokens.issued(desk)).rejects.toThrow('desk has no mesh address yet');
  });
});
