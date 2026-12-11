import type { InstancesStore } from '../store.js';

export class OwnerApiClients {
  constructor(private readonly store: Pick<InstancesStore, 'countOwnerApiClients'>) {}

  count(ownerId: string): Promise<number> {
    return this.store.countOwnerApiClients(ownerId);
  }
}
