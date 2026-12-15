import { BenchService } from '../../checks/index.js';
import { MemoryKeeperService } from '../../memory/index.js';
import type { Database } from '../../platform/index.js';

type BenchDeps = ConstructorParameters<typeof BenchService>[0];
type KeeperDeps = ConstructorParameters<typeof MemoryKeeperService>[0];

export const quietBench = (db: Database, over: Partial<BenchDeps> = {}): BenchService => new BenchService({
  store: db,
  scenarios: async () => [],
  fingerprints: async () => ({}),
  start: async () => undefined,
  serving: async () => undefined,
  changes: { pending: async () => [], comparing: async () => undefined, settle: async () => undefined },
  earlier: async () => [],
  notifyChange: () => undefined,
  practices: { trials: async () => [], settle: async () => undefined },
  benchRunning: async () => false,
  agentsRunning: async () => false,
  idleTimer: async () => undefined,
  notify: () => undefined,
  modelMissing: async () => undefined,
  ...over,
});

export const quietKeeper = (db: Database, over: Partial<KeeperDeps> = {}): MemoryKeeperService => new MemoryKeeperService({
  store: db,
  start: async () => undefined,
  timer: async () => undefined,
  concludeAfterMinutes: async () => undefined,
  modelMissing: async () => undefined,
  ...over,
});
