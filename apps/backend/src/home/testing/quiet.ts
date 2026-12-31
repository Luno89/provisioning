import type { AttentionRead } from '../lib/needs-you.js';

export const quietAttention: AttentionRead = {
  monitoring: { attention: [], firing: [] },
  workloads: [],
  unreadClusters: [],
  waiting: [],
  failures: [],
  dependencies: [],
  signals: [],
  boundToWithdrawn: [],
};
