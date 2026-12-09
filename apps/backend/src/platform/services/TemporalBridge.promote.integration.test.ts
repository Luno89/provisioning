import { anyOf } from '../lib/test-matchers.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { testDatabase } from '../lib/test-database.js';
import type { MongoDB } from '../lib/mongo-db.js';
import { deployProjectBuild, type AppDeployDeps } from '../../infrastructure/services/AppDeploy.js';
import { appDeployDepsFor } from '../../infrastructure/testing/app-deploy-deps.js';
import { testClusterAccess } from '../../infrastructure/testing/cluster-access.js';
import type { ClusterMetadata, ProjectMetadata, PipelineRunMetadata } from '../lib/types.js';

describe('deploying a project\'s build', () => {
  let db: MongoDB;
  let starts: { workflowId: string; taskQueue: string; args: unknown[] }[];
  let deps: AppDeployDeps;

  const project: ProjectMetadata = {
    id: 'proj-1',
    name: 'demo',
    giteaOwner: 'acme',
    giteaRepo: 'demo',
    appType: 'gitapp',
    targetClusterId: 'cluster-1',
    createdAt: '2026-01-01T00:00:00Z',
  };

  const run: PipelineRunMetadata = {
    id: 'run-1',
    projectId: 'proj-1',
    commitSha: 'abc123',
    ref: 'main',
    status: 'succeeded',
    imageTag: 'registry.local/demo:abc123',
    startedAt: '2026-01-01T00:00:00Z',
  };

  beforeEach(async () => {
    db = await testDatabase();
    await db.releases.savePipelineRunInfo(run);
    await db.infrastructure.saveCluster({ id: 'cluster-1', name: 'dev', provider: 'machine', machineId: 'dev2', status: 'healthy' } as ClusterMetadata);
    starts = [];
    deps = appDeployDepsFor({
      db,
      client: () => ({ workflow: { start: async (_type: unknown, options: { workflowId: string; taskQueue: string; args: unknown[] }) => { starts.push(options); return { workflowId: options.workflowId }; } } }) as never,
      masterKey: 'k',
      clusterById: async (id) => (id === 'cluster-1' ? { id, name: 'dev', provider: 'machine', machineId: 'dev2' } as ClusterMetadata : undefined),
      handOver: (clusterId) => testClusterAccess(db).handOver(clusterId),
      logDir: '/tmp',
      toolCalling: {} as never,
    });
  });

  it('starts the app deploy with the build\'s image, records the deployment deploying, and stamps the build with it', async () => {
    const started = await deployProjectBuild(deps, project, run);

    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ workflowId: started.workflowId, taskQueue: 'cluster-ops-queue' });
    expect(starts[0]!.args[0]).toMatchObject({ name: 'demo', clusterName: 'dev', appType: 'gitapp', odooRepo: 'registry.local/demo', odooTag: 'abc123', clusterId: 'cluster-1', machine: { deviceId: 'dev2' } });
    const [deployment] = await db.infrastructure.getDeployments();
    expect(deployment).toMatchObject({ status: 'deploying', gitappProjectId: 'proj-1', gitappImageTag: 'registry.local/demo:abc123', temporalWorkflowId: started.workflowId });
    expect(deployment!.id).not.toBe('demo');
    expect(deployment!.namespace).toMatch(/^demo-[a-f0-9]{6}$/);
    expect(starts[0]!.args[0]).toMatchObject({ namespace: deployment!.namespace });
    const [saved] = (await db.releases.getPipelineRuns()).filter((entry) => entry.id === 'run-1');
    expect(saved).toMatchObject({ deploymentId: deployment!.id, promotedAt: anyOf(String) });
  });

  it('deploys a build as the project\'s owner, so the person can see and remove the app it makes', async () => {
    await deployProjectBuild(deps, { ...project, ownerId: 'owner-7' }, run);
    expect((await db.infrastructure.getDeployments())[0]!.ownerId).toBe('owner-7');
  });

  it('deploys nothing for a build with no image, and leaves the build unstamped', async () => {
    await expect(deployProjectBuild(deps, project, { ...run, imageTag: undefined } as never)).rejects.toThrow('Pipeline run has no built image to promote');
    expect(starts).toEqual([]);
    expect((await db.releases.getPipelineRuns())[0]!.promotedAt).toBeUndefined();
  });
});
