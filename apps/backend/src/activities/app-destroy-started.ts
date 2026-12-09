import { withoutAsk, type DestroyAppArgs } from '../infrastructure/index.js';
import { QUEUES, type DeploymentMetadata } from '../platform/index.js';

export const DESTROY_QUEUE = QUEUES.cluster;

export interface AppToDestroy {
  deploymentId: string;
  workflowId: string;
  taskQueue: string;
  args: DestroyAppArgs;
}

export interface AppDestroyStartedArgs {
  deploymentId: string;
  workflowId: string;
  logFile: string;
}

export interface AppDestroyStarted {
  AppDestroyStartedActivity(args: AppDestroyStartedArgs): Promise<void>;
}

export function appDestroyStarted(deployments: { getDeployments(): Promise<DeploymentMetadata[]>; saveDeployment(deployment: DeploymentMetadata): Promise<void> }): AppDestroyStarted {
  return {
    async AppDestroyStartedActivity({ deploymentId, workflowId, logFile }) {
      const current = (await deployments.getDeployments()).find((one) => one.id === deploymentId);
      if (!current) return;
      await deployments.saveDeployment({ ...withoutAsk(current), status: 'destroying', temporalWorkflowId: workflowId, followedFor: { workflowId, action: 'app-destroy' }, lastLogPath: logFile });
    },
  };
}
