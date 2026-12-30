import { Router, type Request, type Response } from 'express';
import { allowed, asyncRoute, fieldsOf, principalFrom, PROJECT_ASKS, projectResource } from '../../platform/index.js';
import type { Database, PipelineRunMetadata, ProjectMetadata } from '../../platform/index.js';
import { isWorkspaceLanguage, WorkspaceImageService } from '../../engine/index.js';
import { rollupProjectStatus, deploymentForProject } from '../lib/project-status.js';
import { projectView } from '../lib/project-view.js';
import { namesTargetCluster, targetClusterProblem } from '../lib/project-shipping.js';
import type { ClusterService, TemporalBridge } from '../../infrastructure/index.js';
import type { ProjectRemovalService } from '../services/ProjectRemovalService.js';
import type { ProjectRepoService } from '../services/ProjectRepoService.js';
import type { ProjectChannelService } from '../services/ProjectChannelService.js';
import type { GiteaService } from '../services/GiteaService.js';
import type { ProjectReach } from '../lib/project-reach.js';
import { idOf, userOf } from './grove-reach.js';
import { reachedIn } from './reached.js';

export interface ProjectsRouterDeps {
  db: Database;
  projectReach: ProjectReach;
  projectRepoService: Pick<ProjectRepoService, 'createProject'>;
  temporalBridge: Pick<TemporalBridge, 'promoteProjectBuild' | 'askBuildAgain' | 'withdrawBuild'>;
  giteaService: Pick<GiteaService, 'getCommit'>;
  clusterService: Pick<ClusterService, 'getById'>;
  changed: (ownerId: string) => void;
  channels?: Pick<ProjectChannelService, 'ensure'> | undefined;
  removal?: Pick<ProjectRemovalService, 'preview' | 'remove' | 'deleted' | 'restore' | 'purgeNow'> | undefined;
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

const BUILD_ACTIONS = ['build', 'promote'] as const;

export function projectsRouter(deps: ProjectsRouterDeps): Router {
  const {
    db, projectRepoService, temporalBridge,
    giteaService, channels, clusterService,
  } = deps;
  const reached = reachedIn(deps.projectReach);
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
    const principal = principalFrom(req);
    const mine = projects.filter((p) => !p.removal && allowed(principal, 'see', projectResource(p)));
    const [runs, deployments] = await Promise.all([db.releases.getPipelineRuns(), db.infrastructure.getDeployments()]);
    res.json(mine.map((p) => projectView(p, principal, rollupProjectStatus(p, runs, deploymentForProject(p, deployments)))));
  }));

  router.get('/:id/runs', asyncRoute(async (req, res) => {
    const project = await reached(req, res, PROJECT_ASKS.readBuilds);
    if (!project) return;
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
    const can = BUILD_ACTIONS.filter((action) => allowed(principal, action, projectResource(project)));
    res.json(enriched.map((run) => ({ ...run, can })));
  }));

  router.post('/', asyncRoute(async (req, res) => {
    try {
      const body = fieldsOf(req.body);
      const { createRepo, autoDeployOnBuild, language: language_ } = body;
      const name = textOf(body.name);
      const giteaRepo = textOf(body.giteaRepo);
      const targetClusterId = textOf(body.targetClusterId);
      if (!name) return res.status(400).json({ error: 'name is required' });
      const deployable = namesTargetCluster(body.targetClusterId) && Boolean(targetClusterId && await clusterService.getById(targetClusterId, principalFrom(req), 'deploy-to'));
      const clusterProblem = targetClusterProblem(body.targetClusterId, deployable);
      if (clusterProblem) return res.status(400).json({ error: clusterProblem });
      if (!giteaRepo) return res.status(400).json({ error: 'giteaRepo is required' });

      const language = isWorkspaceLanguage(await new WorkspaceImageService(db).list(userOf(req).id), language_) ? language_ : undefined;
      const project = await projectRepoService.createProject(userOf(req).id, {
        name,
        repo: giteaRepo,
        ...(createRepo ? {} : { existing: true }),
        ...(language ? { language } : {}),
        ...(targetClusterId ? { targetClusterId } : {}),
        autoDeployOnBuild: autoDeployOnBuild === true,
        description: `Provisioning project: ${name}`,
      });
      await channels?.ensure(project);
      deps.changed(userOf(req).id);
      res.status(201).json(projectView(project, principalFrom(req)));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }));

  const buildableRun = async (req: Request, res: Response, action: 'build' | 'promote' = 'build'): Promise<{ project: ProjectMetadata; run: PipelineRunMetadata } | undefined> => {
    const project = await reached(req, res, action);
    if (!project) return undefined;
    const run = (await db.releases.getPipelineRuns()).find((r) => r.id === req.params.runId && r.projectId === project.id);
    if (!run) {
      res.status(404).json({ error: 'Run not found' });
      return undefined;
    }
    return { project, run };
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
