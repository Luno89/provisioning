import type { DeploymentMetadata, PipelineRunMetadata } from '../../platform/index.js';

export type FollowedAction = 'app-deploy' | 'app-destroy' | 'app-resize' | 'app-sync-config' | 'pipeline-run';

export const FOLLOWED_DEPLOYMENT_STATUSES = ['deploying', 'destroying'] as const;
export const FOLLOWED_RUN_STATUSES = ['queued', 'running'] as const;

export type FollowedRecord =
  | { kind: 'deployment'; record: DeploymentMetadata }
  | { kind: 'pipeline-run'; record: PipelineRunMetadata };

export function workflowMatch(statuses: readonly string[]): Record<string, unknown> {
  return { status: { $in: [...statuses] }, temporalWorkflowId: { $exists: true, $nin: ['', null] } };
}

export function namesWorkflow(record: { status?: string | undefined; temporalWorkflowId?: string | undefined }, statuses: readonly string[]): boolean {
  return Boolean(record.temporalWorkflowId) && statuses.includes(record.status ?? '');
}

export function followedAction(followed: FollowedRecord): FollowedAction | undefined {
  const { record } = followed;
  if (followed.kind === 'pipeline-run') return namesWorkflow(record, FOLLOWED_RUN_STATUSES) ? 'pipeline-run' : undefined;
  if (!namesWorkflow(record, FOLLOWED_DEPLOYMENT_STATUSES)) return undefined;
  if (record.status !== 'deploying') return 'app-destroy';
  return record.followedFor && record.followedFor.workflowId === record.temporalWorkflowId ? record.followedFor.action : 'app-deploy';
}

const FOLLOWED_WHAT: Record<Exclude<FollowedAction, 'pipeline-run'>, string> = {
  'app-deploy': 'the deploy',
  'app-resize': 'the disk resize',
  'app-sync-config': 'the settings change',
  'app-destroy': 'the removal',
};

export function followedWhat(action: FollowedAction, name: string): string {
  return action === 'pipeline-run' ? 'the build' : `${FOLLOWED_WHAT[action]} of ${name}`;
}
