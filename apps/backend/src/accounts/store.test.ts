import { accountsStoreContract } from './testing/store-contract.js';
import { MemoryAccountsStore } from './testing/memory-store.js';

accountsStoreContract(
  async () => new MemoryAccountsStore(),
  async (members) => new MemoryAccountsStore(new Map([['projectMembers', new Map(members.map((member) => [member.id, { ...member }]))]])),
);
