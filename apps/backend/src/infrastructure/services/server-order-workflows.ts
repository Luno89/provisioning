import type { Client } from '@temporalio/client';
import { startedFor } from '../../platform/index.js';
import { orderStartOf, rootNodeWorkflowId, type ServerOrder } from '../lib/server-orders.js';
import { backupsAgainSignal, keyInstalledSignal, RootNodeWorkflow } from '../../workflows/RootNodeWorkflow.js';
import type { OrderSignal, ServerOrderDeps } from './ServerOrderService.js';

export interface OrderWorkflowsOn {
  client: () => Promise<Pick<Client, 'workflow'>>;
  queue: string;
}

const SIGNALS = { keyInstalled: keyInstalledSignal, backupsAgain: backupsAgainSignal } satisfies Record<OrderSignal, unknown>;

export interface ServerOrderWorkflows extends Required<Pick<ServerOrderDeps, 'stopFollowing' | 'signalOrder'>> {
  startFollowing: (order: Pick<ServerOrder, 'id' | 'ownerId' | 'takeOver'>) => Promise<string>;
}

export function serverOrderWorkflowsOn(on: OrderWorkflowsOn): ServerOrderWorkflows {
  return {
    async startFollowing(order) {
      const workflowId = rootNodeWorkflowId(order.id);
      await (await on.client()).workflow.start(RootNodeWorkflow, {
        workflowId,
        taskQueue: on.queue,
        args: [order.id, orderStartOf(order)],
        ...startedFor(order.ownerId),
      });
      return workflowId;
    },
    async stopFollowing(workflowId) {
      await (await on.client()).workflow.getHandle(workflowId).cancel();
    },
    async signalOrder(workflowId, signal) {
      await (await on.client()).workflow.getHandle(workflowId).signal(SIGNALS[signal]);
    },
  };
}
