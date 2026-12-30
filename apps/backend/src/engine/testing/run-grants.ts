import { asPerson, type Principal } from '../../platform/lib/permissions.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { RunGrantService, type RunGrantDeps } from '../services/RunGrantService.js';
import { RunTokens, type RunTokenStore } from '../services/RunTokens.js';
import { runCopiesFor, type RunCopies, type RunCopyStore } from '../services/RunCopies.js';

export const tokensNotAsked = (store: RunTokenStore): RunTokens =>
  new RunTokens({ store, root: { none: 'these tests ask root for no run token' }, dataKey: 'run-grants-test-key', log: () => undefined, refusals: refusalsFail });

export const refusalsFail = { refused: (dependency: string, reason: string): void => { throw new Error(`these tests expect nothing refused for good, yet ${dependency} refused: ${reason}`); } };

export const grantsOver = (store: RunGrantDeps['store'] & RunTokenStore, over: Omit<Partial<RunGrantDeps>, 'store'> = {}): RunGrantService =>
  new RunGrantService({ store, tokens: tokensNotAsked(store), ...over });

export const NO_MACHINE_JOINED = 'no machine is joined in these tests';
export const NO_MODEL_ADDED = 'no model is added in these tests';

export const reachingNoMachineOrModel = () => ({
  machines: async (): Promise<string> => NO_MACHINE_JOINED,
  models: { route: async (): Promise<never> => { throw new Error(NO_MODEL_ADDED); } },
});

export const copiesIn = (store: RunCopyStore): RunCopies => runCopiesFor(store, { models: reachingNoMachineOrModel().models });

export const grantsActingAsOwner = (store: RunGrantDeps['store'] & RunTokenStore & RunCopyStore) => ({
  grants: grantsOver(store),
  copies: copiesIn(store),
  principal: async (ownerId: string): Promise<Principal> => asPerson(ownerId),
});

export const grantsHeldInMemory =(): RunGrantService => grantsOver(memoryDatabase().engine);

export async function grantHeld(grants: RunGrantService, over: { ownerId?: string; runId?: string; principal?: Principal } = {}): Promise<string> {
  const ownerId = over.ownerId ?? 'user-1';
  const grant = await grants.issue({ ownerId, runId: over.runId ?? 'run-1', principal: over.principal ?? asPerson(ownerId), startedBy: 'person' });
  return grant.id;
}

export const runsActingAsTheirOwner = (grants: RunGrantService = grantsHeldInMemory()) => ({
  grants,
  principal: async (ownerId: string): Promise<Principal> => asPerson(ownerId),
  copies: copiesIn(memoryDatabase().engine),
  ...reachingNoMachineOrModel(),
});

export const hostGrants = (grants: RunGrantService = grantsHeldInMemory()) => ({
  check: (grantId: string, tool: string, projectId: string | undefined) => grants.check(grantId, tool, projectId),
  grant: (id: string) => grants.grant(id),
  tellsBuilds: (turnId: string) => grants.tellsBuilds(turnId),
  keepHandover: (ownerId: string, runId: string, handover: Parameters<RunGrantService['keepHandover']>[2]) => grants.keepHandover(ownerId, runId, handover),
});
