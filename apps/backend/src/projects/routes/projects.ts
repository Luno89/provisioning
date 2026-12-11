import { Router, type Request, type Response } from 'express';
import { allowed, asyncRoute, authorize, fieldsOf, principalFrom, trimmedText } from '../../platform/index.js';
import type { Database, LocalEgressRule, LocalAgentDeviceMetadata, PartialInfo, PipelineRunMetadata, Principal, ProjectMetadata } from '../../platform/index.js';
import { isWorkspaceLanguage, WorkspaceImageService } from '../../engine/index.js';
import { v4 as uuidv4 } from 'uuid';
import { rollupProjectStatus, deploymentForProject } from '../lib/project-status.js';
import { namesTargetCluster, targetClusterProblem } from '../lib/project-shipping.js';
import { validateLocalEgressRules } from '../../infrastructure/index.js';
import type { ClusterService, TemporalBridge } from '../../infrastructure/index.js';
import type { ProjectRemovalService } from '../services/ProjectRemovalService.js';
import type { ProjectRepoService } from '../services/ProjectRepoService.js';
import type { ProjectChannelService } from '../services/ProjectChannelService.js';
import type { GiteaService } from '../services/GiteaService.js';

export interface ProjectsRouterDeps {
  db: Database;
  getOwnedProject: (id: string, principal: Principal) => Promise<ProjectMetadata | undefined>;
  projectRepoService: Pick<ProjectRepoService, 'createProject'>;
  temporalBridge: Pick<TemporalBridge, 'promoteProjectBuild' | 'askBuildAgain' | 'withdrawBuild'>;
  giteaService: Pick<GiteaService, 'getCommit'>;
  clusterService: Pick<ClusterService, 'getById'>;
  channels?: Pick<ProjectChannelService, 'ensure'> | undefined;
  removal?: Pick<ProjectRemovalService, 'preview' | 'remove' | 'deleted' | 'restore' | 'purgeNow'> | undefined;
}

type ExecutionTarget = NonNullable<ProjectMetadata['executionTarget']>;

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

const approvalOf = (value: unknown): 'auto' | 'plan' | undefined =>
  (value === 'auto' || value === 'plan' ? value : undefined);

const localTarget = (deviceId: string, path: string | undefined, egress: unknown): ExecutionTarget => ({
  kind: 'local-device',
  deviceId,
  ...(path ? { path } : {}),
  ...(Array.isArray(egress) && egress.length ? { egress: egress as LocalEgressRule[] } : {}),
});

const BUILD_ACTIONS = ['build', 'promote'] as const;

const idOf = (req: Request): string => String(req.params.id ?? '');

const userOf = (req: Request): { id: string; email: string } =>
  (req as unknown as { user: { id: string; email: string } }).user;

const claimedByAnotherProject = (
  projects: readonly ProjectMetadata[], deviceId: string, path: string | undefined, excludeProjectId?: string,
): boolean =>
  projects.some((p) => p.id !== excludeProjectId
    && p.executionTarget?.kind === 'local-device'
    && p.executionTarget.deviceId === deviceId
    && (p.executionTarget.path ?? '') === (path ?? ''));

export function projectsRouter(deps: ProjectsRouterDeps): Router {
  const {
    db, projectRepoService, temporalBridge, getOwnedProject,
    giteaService, channels, clusterService,
  } = deps;
  const ownDevice = async (req: Request, deviceId: string): Promise<LocalAgentDeviceMetadata | undefined> => (await db.machines.getLocalAgentDevices())
    .find((d) => d.id === deviceId && allowed(principalFrom(req), 'see', { kind: 'record', noun: 'machine', ownerId: d.ownerId }));
  const router = Router();

  router.get('/deleted', asyncRoute(async (req, res) => {
    if (!deps.removal) return res.status(404).json({ error: 'Projects cannot be deleted here' });
    return res.json(await deps.removal.deleted(userOf(req).id));
  }));

  router.post('/:id/restore', asyncRoute(async (req, res) => {
    if (!deps.removal) return res.status(404).json({ error: 'Projects cannot be deleted here' });
    const outcome = await deps.removal.restore(userOf(req).id, idOf(req));
    if (!outcome.ok) return res.status(outcome.refusal.status).json({ error: outcome.refusal.error });
    return res.json({ name: outcome.name, renamed: outcome.renamed, secrets: outcome.secrets });
  }));

  router.post('/:id/purge', asyncRoute(async (req, res) => {
    if (!deps.removal) return res.status(404).json({ error: 'Projects cannot be deleted here' });
    const outcome = await deps.removal.purgeNow(userOf(req).id, idOf(req), textOf(fieldsOf(req.body).confirm) ?? '');
    if (!outcome.ok) return res.status(outcome.refusal.status).json({ error: outcome.refusal.error });
    return res.status(202).json({});
  }));

  router.get('/', asyncRoute(async (req, res) => {
    const projects = await db.projects.getProjects();
    const mine = projects.filter((p) => !p.removal && allowed(principalFrom(req), 'see', { kind: 'project', ownerId: p.ownerId }));
    const [runs, deployments] = await Promise.all([db.releases.getPipelineRuns(), db.infrastructure.getDeployments()]);
    res.json(mine.map((p) => ({
      ...p,
      ...rollupProjectStatus(p, runs, deploymentForProject(p, deployments)),
    })));
  }));

  router.get('/:id/runs', asyncRoute(async (req, res) => {
    const project = await getOwnedProject(idOf(req), principalFrom(req));
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }
    const runs = (await db.releases.getPipelineRuns())
      .filter((r) => r.projectId === req.params.id)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

    const enriched = await Promise.all(runs.map(async (run) => {
      if (run.commitMessage || !run.commitSha || !project.giteaOwner || !project.giteaRepo) return run;
      try {
        const commit = await giteaService.getCommit(project.giteaOwner, project.giteaRepo, run.commitSha);
        if (!commit?.message) return run;
        const updated = await db.releases.savePipelineRunInfo({ id: run.id, commitMessage: commit.message });
        return updated;
      } catch {
        return run;
      }
    }));

    const principal = principalFrom(req);
    const can = BUILD_ACTIONS.filter((action) => allowed(principal, action, { kind: 'project', id: project.id, ownerId: project.ownerId }));
    res.json(enriched.map((run) => ({ ...run, can })));
  }));

  router.post('/', asyncRoute(async (req, res) => {
    try {
      const body = fieldsOf(req.body);
      const { createRepo, autoDeployOnBuild, language: language_, executionTargetEgress } = body;
      const name = textOf(body.name);
      const giteaRepo = textOf(body.giteaRepo);
      const targetClusterId = textOf(body.targetClusterId);
      const executionTargetDeviceId = textOf(body.executionTargetDeviceId);
      const executionApproval = approvalOf(body.executionApproval);
      if (!name) return res.status(400).json({ error: 'name is required' });
      const deployable = namesTargetCluster(body.targetClusterId) && Boolean(targetClusterId && await clusterService.getById(targetClusterId, principalFrom(req), 'deploy-to'));
      const clusterProblem = targetClusterProblem(body.targetClusterId, deployable);
      if (clusterProblem) return res.status(400).json({ error: clusterProblem });
      if (!giteaRepo && !executionTargetDeviceId) {
        return res.status(400).json({ error: 'giteaRepo is required unless the project runs on a registered local machine' });
      }

      const path = trimmedText(body.executionTargetPath);

      let executionTarget: ExecutionTarget | undefined;
      if (executionTargetDeviceId) {
        const owned = await ownDevice(req, executionTargetDeviceId);
        if (!owned) return res.status(400).json({ error: 'Unknown local execution device' });

        if (claimedByAnotherProject(await db.projects.getProjects(), executionTargetDeviceId, path)) {
          return res.status(409).json({ error: 'That machine (at that path) is already the execution target for another project.' });
        }

        const egressError = validateLocalEgressRules(executionTargetEgress);
        if (egressError) return res.status(400).json({ error: egressError });

        executionTarget = localTarget(owned.id, path, executionTargetEgress);
      }

      const language = isWorkspaceLanguage(await new WorkspaceImageService(db).list(userOf(req).id), language_) ? language_ : undefined;
      const extra = {
        ...(executionTarget ? { executionTarget } : {}),
        ...(executionTarget && executionApproval ? { executionApproval } : {}),
      };

      const project = giteaRepo
        ? await projectRepoService.createProject(userOf(req).id, {
          name,
          repo: giteaRepo,
          ...(createRepo ? {} : { existing: true }),
          ...(language ? { language } : {}),
          ...(targetClusterId ? { targetClusterId } : {}),
          autoDeployOnBuild: autoDeployOnBuild === true,
          description: `Provisioning project: ${name}`,
          extra,
        })
        : await db.projects.saveProjectInfo({
          id: uuidv4(),
          name,
          ownerId: userOf(req).id,
          ...(language ? { language } : {}),
          appType: 'local',
          ...extra,
          autoDeployOnBuild: false,
          createdAt: new Date().toISOString(),
        });
      await channels?.ensure(project);
      res.status(201).json(project);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }));

  router.patch('/:id', asyncRoute(async (req, res) => {
    const project = await getOwnedProject(idOf(req), principalFrom(req));
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const may = authorize(principalFrom(req), 'change', { kind: 'project', id: project.id, ownerId: project.ownerId });
    if (!may.allowed) return res.status(may.status).json({ error: may.error });

    const body = fieldsOf(req.body);
    const { executionTargetEgress } = body;
    const executionApproval = approvalOf(body.executionApproval);
    const patch: PartialInfo<ProjectMetadata> = { id: project.id };

    if (body.executionTargetDeviceId !== undefined) {
      const executionTargetDeviceId = body.executionTargetDeviceId ? String(body.executionTargetDeviceId) : undefined;
      if (executionTargetDeviceId) {
        const owned = await ownDevice(req, executionTargetDeviceId);
        if (!owned) return res.status(400).json({ error: 'Unknown local execution device' });

        const path = trimmedText(body.executionTargetPath);

        if (claimedByAnotherProject(await db.projects.getProjects(), executionTargetDeviceId, path, project.id)) {
          return res.status(409).json({ error: 'That machine (at that path) is already the execution target for another project.' });
        }

        const egressError = validateLocalEgressRules(executionTargetEgress);
        if (egressError) return res.status(400).json({ error: egressError });

        patch.executionTarget = localTarget(owned.id, path, executionTargetEgress);
      } else {
        patch.executionTarget = { kind: 'k8s' };
      }
    }

    if (executionApproval) {
      patch.executionApproval = executionApproval;
    }

    const updated = await db.projects.saveProjectInfo(patch);
    res.json(updated);
  }));

  const buildableRun = async (req: Request, res: Response, action: 'build' | 'promote' = 'build'): Promise<{ project: ProjectMetadata; run: PipelineRunMetadata } | undefined> => {
    const project = await getOwnedProject(idOf(req), principalFrom(req));
    const run = project && (await db.releases.getPipelineRuns()).find((r) => r.id === req.params.runId && r.projectId === project.id);
    const may = project && authorize(principalFrom(req), action, { kind: 'project', id: project.id, ownerId: project.ownerId });
    if (!project) res.status(404).json({ error: 'Project not found' });
    else if (!run) res.status(404).json({ error: 'Run not found' });
    else if (may && !may.allowed) res.status(may.status).json({ error: may.error });
    else return { project, run };
    return undefined;
  };

  router.post('/:id/runs/:runId/ask', asyncRoute(async (req, res) => {
    const found = await buildableRun(req, res);
    if (!found) return undefined;
    const { project, run } = found;
    const info = await temporalBridge.askBuildAgain(project, run);
    if (info.failed) return res.status(502).json({ error: info.failed });
    return res.status(202).json({ workflowId: info.id, ...(info.waiting ? { state: 'waiting', waiting: info.waiting } : { state: 'running' }) });
  }));

  router.delete('/:id/runs/:runId/ask', asyncRoute(async (req, res) => {
    const found = await buildableRun(req, res);
    if (!found) return undefined;
    const { project, run } = found;
    if ((await temporalBridge.withdrawBuild(project, run)) === 'nothing-asked') return res.status(409).json({ error: 'this build has nothing asked that has not started' });
    return res.json({ withdrawn: true });
  }));

  router.post('/:id/runs/:runId/promote', asyncRoute(async (req, res) => {
    try {
      const user = userOf(req);
      const found = await buildableRun(req, res, 'promote');
      if (!found) return undefined;
      const info = await temporalBridge.promoteProjectBuild(found.project, found.run, user?.id);
      res.status(202).json({ message: 'Promoting build to deployment', workflowId: info.id, deploymentId: info.resourceId });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  }));

  const { removal } = deps;

  router.get('/:id/removal', asyncRoute(async (req, res) => {
    if (!removal) return res.status(404).json({ error: 'Projects cannot be deleted here' });
    const preview = await removal.preview(userOf(req).id, idOf(req));
    if (!preview) return res.status(404).json({ error: 'Project not found' });
    return res.json(preview);
  }));

  router.delete('/:id', asyncRoute(async (req, res) => {
    if (!removal) return res.status(404).json({ error: 'Projects cannot be deleted here' });
    const body = fieldsOf(req.body);
    const confirm = textOf(body.confirm) ?? '';
    const mode = body.mode === 'archive' || body.mode === 'permanent' ? body.mode : undefined;
    if (!mode) return res.status(400).json({ error: 'Say whether to keep the project for 90 days or delete it for good now' });
    const outcome = await removal.remove(userOf(req).id, idOf(req), confirm, mode);
    if (!outcome.ok) return res.status(outcome.refusal.status).json(outcome.refusal);
    return res.status(202).json({ deletion: outcome.deletion });
  }));

  return router;
}
