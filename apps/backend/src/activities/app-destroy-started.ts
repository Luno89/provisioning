import type { DestroyAppArgs } from '../infrastructure/index.js';
import type { DeploymentMetadata, PartialInfo } from '../platform/index.js';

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

export function appDestroyStarted(deployments: { saveDeploymentInfo(deployment: PartialInfo<DeploymentMetadata>): Promise<unknown> }): AppDestroyStarted {
  return {
    async AppDestroyStartedActivity({ deploymentId, workflowId, logFile }) {
      await deployments.saveDeploymentInfo({ id: deploymentId, status: 'destroying', temporalWorkflowId: workflowId, followedFor: { workflowId, action: 'app-destroy' }, lastLogPath: logFile });
    },
  };
}
