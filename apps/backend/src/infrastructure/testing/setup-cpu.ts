import type { SetupCpuControl } from '../services/Provisioning.js';

export const nothingRunsHere: SetupCpuControl = {
  cap: async () => ({ capped: false, why: 'nothing of yours runs on this machine, so setup uses all of it' }),
  lift: async () => undefined,
};
