import { startChild } from '@temporalio/workflow';
import { executeDestroyAppWorkflow } from './DestroyAppWorkflow.js';
import type { AppDestroyStarted, AppToDestroy } from '../activities/app-destroy-started.js';

export async function destroyEach(apps: readonly AppToDestroy[], steps: AppDestroyStarted, removed: () => Promise<void>): Promise<number> {
  for (const app of apps) {
    const destroy = await startChild(executeDestroyAppWorkflow, { workflowId: app.workflowId, taskQueue: app.taskQueue, args: [app.args] });
    await steps.AppDestroyStartedActivity({ deploymentId: app.deploymentId, workflowId: app.workflowId, logFile: app.args.logFile });
    await destroy.result();
    await removed();
  }
  return apps.length;
}
