import { followedAction } from './followed-work.js';
import { DependencyDownError, failureOf } from '../../platform/lib/dependencies.js';
import type { AppJobAction, AppJobAsk, AskWaiting, DeploymentMetadata } from '../../platform/index.js';

export const appJobId = (deploymentId: string, generation: number): string => `app-${deploymentId}-${generation}`;

export const pipelineWorkflowIdOf = (projectId: string, commitSha: string): string => `pipeline-run-${projectId}-${commitSha}`;

export const pipelineRunIdOf = (projectId: string, commitSha: string): string => `${projectId}-${commitSha}`;

const BEING: Record<AppJobAction, string> = {
  'app-deploy': 'deployed',
  'app-resize': 'resized',
  'app-sync-config': 'given its new settings',
  'app-destroy': 'removed',
};

export class AppBusy extends Error {
  readonly status = 409;

  constructor(name: string, readonly action: AppJobAction) {
    super(`${name} is already being ${BEING[action]}; wait for it or stop it`);
    this.name = 'AppBusy';
  }
}

export function askOf(
  dep: Pick<DeploymentMetadata, 'generation'>,
  action: AppJobAction,
  given: { at: string; logPath: string; newStorage?: Record<string, string> | undefined },
): AppJobAsk {
  return { action, generation: (dep.generation ?? 0) + 1, at: given.at, logPath: given.logPath, ...(given.newStorage ? { newStorage: given.newStorage } : {}) };
}

export function jobUnderway(dep: DeploymentMetadata): AppJobAction | undefined {
  if (dep.asked) return dep.asked.action;
  const followed = followedAction({ kind: 'deployment', record: dep });
  return followed === 'pipeline-run' ? undefined : followed;
}

export function neverStarted(dep: DeploymentMetadata): string | undefined {
  if (dep.asked || dep.temporalWorkflowId) return undefined;
  if (dep.status === 'deploying') return 'its workflow never started; deploy again';
  if (dep.status === 'destroying') return 'its removal never started; remove it again';
  return undefined;
}

export function startedRecord(dep: DeploymentMetadata, ask: AppJobAsk): DeploymentMetadata {
  const { asked: _asked, ...rest } = dep;
  const workflowId = appJobId(dep.id, ask.generation);
  return {
    ...rest,
    status: ask.action === 'app-destroy' ? 'destroying' : 'deploying',
    temporalWorkflowId: workflowId,
    followedFor: { workflowId, action: ask.action, ...(ask.newStorage ? { newStorage: ask.newStorage } : {}) },
    generation: ask.generation,
    lastLogPath: ask.logPath,
    ...(ask.action === 'app-destroy' ? {} : { healthReason: '', deployNotes: [] }),
  };
}

export function withoutAsk(dep: DeploymentMetadata): DeploymentMetadata {
  const { asked: _asked, ...rest } = dep;
  return rest;
}

export function waitingOn(error: unknown, now: Date): AskWaiting {
  if (error instanceof DependencyDownError) return { dependency: 'temporal', since: error.since, reason: error.reason };
  return { dependency: 'temporal', since: now.toISOString(), reason: failureOf(error).reason };
}
