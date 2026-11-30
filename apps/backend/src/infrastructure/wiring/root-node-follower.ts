import { getTemporalClient, QUEUES, startedFor } from '../../platform/index.js';
import { RootNodeWorkflow } from '../../workflows/RootNodeWorkflow.js';
import { rootNodeWorkflowId } from '../lib/server-orders.js';
import type { ServerOrderDeps } from '../services/ServerOrderService.js';

export function rootNodeFollower(): Required<Pick<ServerOrderDeps, 'startFollowing' | 'stopFollowing'>> {
  return {
    startFollowing: async (order) => {
      const workflowId = rootNodeWorkflowId(order.id);
      await (await getTemporalClient()).workflow.start(RootNodeWorkflow, {
        workflowId,
        taskQueue: QUEUES.host,
        args: [order.id],
        ...startedFor(order.ownerId),
      });
      return workflowId;
    },
    stopFollowing: async (workflowId) => {
      await (await getTemporalClient()).workflow.getHandle(workflowId).cancel();
    },
  };
}
