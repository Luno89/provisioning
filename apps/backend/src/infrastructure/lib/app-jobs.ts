import { followedAction } from './followed-work.js';
import type { WorkFailure } from './work-failures.js';
import { DEPENDENCIES, DependencyDownError, failureOf, type DependencyId } from '../../platform/lib/dependencies.js';
import { ODOO_PROJECT_APP } from '../../releases/lib/odoo-release.js';
import type { AppJobAction, AppJobAsk, AskWaiting, DeploymentMetadata, PipelineRunMetadata } from '../../platform/index.js';

export const appJobId = (deploymentId: string, generation: number): string => `app-${deploymentId}-${generation}`;

export const pipelineWorkflowIdOf = (projectId: string, commitSha: string, attempt?: number): string => `pipeline-run-${projectId}-${commitSha}${attempt === undefined ? '' : `-${attempt}`}`;

export const pipelineRunIdOf = (projectId: string, commitSha: string, attempt: number): string => `${projectId}-${commitSha}-${attempt}`;

export function latestAttempt(runs: readonly PipelineRunMetadata[], projectId: string, commitSha: string): PipelineRunMetadata | undefined {
  return runs.filter((run) => run.projectId === projectId && run.commitSha === commitSha).sort((a, b) => (b.attempt ?? 0) - (a.attempt ?? 0))[0];
}

export const buildUnderway = (run: PipelineRunMetadata): boolean => (run.status === 'queued' || run.status === 'running') && !run.refused;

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

export type Asked = Pick<AppJobAsk, 'newStorage' | 'withSettings' | 'removeModel' | 'signInOnly'>;

export const whatWasAsked = (given: Asked): Asked => ({
  ...(given.newStorage ? { newStorage: given.newStorage } : {}),
  ...(given.withSettings ? { withSettings: true } : {}),
  ...(given.removeModel ? { removeModel: true } : {}),
  ...(given.signInOnly ? { signInOnly: true } : {}),
});

export function askOf(dep: Pick<DeploymentMetadata, 'generation'>, action: AppJobAction, given: Asked & { at: string; logPath: string }): AppJobAsk {
  return { action, generation: (dep.generation ?? 0) + 1, at: given.at, logPath: given.logPath, ...whatWasAsked(given) };
}

export function jobUnderway(dep: DeploymentMetadata): AppJobAction | undefined {
  if (dep.asked && !dep.asked.refused) return dep.asked.action;
  const followed = followedAction({ kind: 'deployment', record: dep });
  return followed === 'pipeline-run' ? undefined : followed;
}

export function neverStarted(dep: DeploymentMetadata): string | undefined {
  if (dep.asked || dep.temporalWorkflowId || dep.appType === ODOO_PROJECT_APP) return undefined;
  if (dep.status === 'deploying') return 'its workflow never started; deploy again';
  if (dep.status === 'destroying') return 'its removal never started; remove it again';
  return undefined;
}

export function resizeAskedOf(dep: DeploymentMetadata): Record<string, string> {
  if (jobUnderway(dep) !== 'app-resize') return {};
  return (dep.asked && !dep.asked.refused ? dep.asked.newStorage : dep.followedFor?.newStorage) ?? {};
}

export function startedRecord(dep: DeploymentMetadata, ask: AppJobAsk): DeploymentMetadata {
  const { asked: _asked, resizeRefused, ...rest } = dep;
  const workflowId = appJobId(dep.id, ask.generation);
  const resizing = ask.action === 'app-resize';
  return {
    ...rest,
    ...(resizing || !resizeRefused ? {} : { resizeRefused }),
    status: ask.action === 'app-destroy' ? 'destroying' : 'deploying',
    temporalWorkflowId: workflowId,
    followedFor: {
      workflowId,
      action: ask.action,
      ...whatWasAsked(ask),
      ...(ask.action === 'app-destroy' ? {} : { statusBefore: dep.status }),
    },
    generation: ask.generation,
    lastLogPath: ask.logPath,
    ...(ask.action === 'app-destroy' ? {} : { healthReason: '', deployNotes: [] }),
  };
}

export function withoutAsk(dep: DeploymentMetadata): DeploymentMetadata {
  const { asked, ...rest } = dep;
  return asked ? { ...rest, generation: Math.max(rest.generation ?? 0, asked.generation) } : rest;
}

export interface BuildArgs {
  projectId: string;
  giteaOwner: string;
  giteaRepo: string;
  commitSha: string;
  ref: string;
  logFile: string;
  runId: string;
}

export function buildArgsOf(project: { id: string; giteaOwner: string; giteaRepo: string }, run: Pick<PipelineRunMetadata, 'id' | 'commitSha' | 'ref'> & { logFile: string }): BuildArgs {
  return { projectId: project.id, giteaOwner: project.giteaOwner, giteaRepo: project.giteaRepo, commitSha: run.commitSha, ref: run.ref, logFile: run.logFile, runId: run.id };
}

export function refusedWork(workflowId: string, ownerId: string, title: string, why: string, at: string): WorkFailure {
  return { id: `refused:${workflowId}:${at}`, ownerId, workflowId, kind: 'deploy', title, opens: { kind: 'temporal', id: workflowId }, reason: why, failedAt: at };
}

export function waitingOn(error: unknown, now: Date, dependency: DependencyId = 'temporal'): AskWaiting {
  if (error instanceof DependencyDownError) return { dependency: error.dependency, name: DEPENDENCIES[error.dependency].name, since: error.since, reason: error.reason };
  return { dependency, name: DEPENDENCIES[dependency].name, since: now.toISOString(), reason: failureOf(error).reason };
}
