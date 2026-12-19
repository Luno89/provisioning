import type { MachineChoice } from '@koala/agent-engine/procedure';
import type { LocalAgentDeviceMetadata } from '../../platform/index.js';
import { machineChoiceProblem, recordedMachine } from '../lib/machines.js';
import type { MachinesStore } from '../store.js';

export type MachineProblems = (choice: MachineChoice) => string | undefined;

export class OwnersMachines {
  constructor(private readonly store: Pick<MachinesStore, 'getLocalAgentDevices'>) {}

  private async of(ownerId: string): Promise<LocalAgentDeviceMetadata[]> {
    return (await this.store.getLocalAgentDevices()).filter((device) => device.ownerId === ownerId);
  }

  readonly problems = async (ownerId: string): Promise<MachineProblems> => {
    const devices = await this.of(ownerId);
    return (choice) => {
      const device = devices.find((one) => one.id === choice.deviceId);
      return machineChoiceProblem(device ? recordedMachine(device) : undefined, choice.agent, { waitsToConnect: true, model: choice.model });
    };
  };

  readonly problem = async (ownerId: string, choice: MachineChoice): Promise<string | undefined> => (await this.problems(ownerId))(choice);

  readonly name = async (ownerId: string, deviceId: string): Promise<string | undefined> => (await this.of(ownerId)).find((device) => device.id === deviceId)?.name;
}
