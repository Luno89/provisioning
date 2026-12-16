import { WorkflowExecutionAlreadyStartedError, type WorkflowClient } from '@temporalio/client';
import type { RunStarter } from './registries/run-starter.js';
import { workflowOfRun } from './temporal/contracts.js';
import { closedWith, type ClosedAs } from '../platform/lib/workflow-close.js';
import type { ProvisionRuns } from '../infrastructure/index.js';

export function endedWhy(closed: { as: ClosedAs; why?: string | undefined }): string {
  switch (closed.as) {
    case 'FAILED':
      return `the setup's run failed: ${closed.why ?? 'it gave no reason'}`;
    case 'CANCELLED':
      return 'the setup\'s run was stopped';
    case 'TERMINATED':
      return 'the setup\'s run was ended from outside Koala';
    case 'NOT_FOUND':
      return closed.why ?? 'Temporal no longer has the setup\'s run';
    default:
      return 'the setup\'s run finished without saying how its pieces ended';
  }
}

export function engineProvisionRuns(deps: {
  runs: Pick<RunStarter, 'start'>;
  client: () => Pick<WorkflowClient, 'getHandle' | 'withAbortSignal'> | undefined;
  connected: () => Promise<void>;
  agent: string;
}): ProvisionRuns {
  const reached = () => {
    const client = deps.client();
    if (!client) throw new Error('Temporal is not reachable, so the setup\'s run cannot be followed');
    return client;
  };

  return {
    async start(input) {
      await deps.connected();
      try {
        await deps.runs.start({
          ownerId: input.ownerId,
          agentSlug: deps.agent,
          message: 'Set Koala up.',
          runId: input.recordId,
          inputs: { ...input },
          startedBy: 'platform',
        });
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
      }
      return workflowOfRun(input.recordId);
    },

    async ended(workflowId, signal) {
      await deps.connected();
      const client = reached();
      return client.withAbortSignal(signal, async () => endedWhy(await closedWith(client.getHandle(workflowId), signal)));
    },
  };
}
