import { beforeEach, describe, expect, it } from 'vitest';
import { mock, mockFn } from 'vitest-mock-extended';
import type { KubeRunner } from '../engine-host/sandboxes/kube.js';
import type { Database } from '../platform/lib/db-interface.js';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import { planAppDestroys, createProjectRemovalActivities, type ProjectRemovalActivities, type ProjectRemovalDeps } from './RemoveProjectActivities.js';
import { seedTwoProjects } from '../projects/testing/project-world.js';

type Files = ProjectRemovalDeps['files'];
type Artifacts = NonNullable<ProjectRemovalDeps['artifacts']>;

let db: Database;
let kube: ReturnType<typeof mockFn<KubeRunner>>;
let repositories: ReturnType<typeof mock<ProjectRemovalDeps['repositories']>>;
let secrets: ReturnType<typeof mock<ProjectRemovalDeps['secrets']>>;
let files: ReturnType<typeof mock<Files>>;
let artifacts: ReturnType<typeof mock<Artifacts>>;

const at = 'then';

const steps = (over: Partial<ProjectRemovalDeps> = {}): ProjectRemovalActivities => createProjectRemovalActivities({
  store: db,
  kube,
  repositories,
  secrets,
  webhooks: { unhook: async () => 0 },
  files,
  memoryIndex: { unindex: async () => undefined },
  apps: {
    clusterById: async (id) => (id === 'system' ? { id: 'system', name: 'koala', provider: 'machine', machineId: 'koala', status: 'running' } as never : undefined),
    handOver: async (clusterId: string) => ({ clusterId, reach: { clusterId, kind: 'koala' as const } }), 
    logFile: () => '/logs/destroy.log',
    taskQueue: 'cluster-ops-queue',
  },
  ...over,
});

beforeEach(async () => {
  db = memoryDatabase();
  kube = mockFn<KubeRunner>();
  kube.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  repositories = mock<ProjectRemovalDeps['repositories']>();
  secrets = mock<ProjectRemovalDeps['secrets']>();
  secrets.removeProject.mockResolvedValue({ workspace: true, readers: 1 });
  files = mock<Files>();
  files.removeProjectFiles.mockResolvedValue(3);
  artifacts = mock<Artifacts>();
  await seedTwoProjects(db, at);
});

describe('the steps that delete a project', () => {
  it('deletes those of its trees\' workspaces and their conversations\' that are there, in one call, its secrets, and its repositories', async () => {
    kube.mockImplementation(async (args) => (args[0] === 'get' ? { stdout: 'namespace/koala-run-tree-t1\n', stderr: '', exitCode: 0 } : { stdout: '', stderr: '', exitCode: 0 }));
    expect(await steps().RemoveProjectWorkspacesActivity({ projectId: 'p1' })).toBe(1);
    expect(kube.mock.calls).toEqual([
      [['get', 'namespace', 'koala-run-tree-t1', 'koala-run-conversation-c1', '--ignore-not-found', '-o', 'name']],
      [['delete', 'namespace', 'koala-run-tree-t1', '--ignore-not-found', '--wait=true', '--timeout=720h']],
    ]);
    await steps().RemoveProjectSecretsActivity({ projectId: 'p1' });
    expect(secrets.removeProject).toHaveBeenCalledWith('p1');
    expect(await steps().RemoveProjectRepositoriesActivity({ projectId: 'p1' })).toEqual(['koala-bo/shop-p1', 'koala-bo/tree-t1', 'koala-bo/research-c1']);
    expect(repositories.deleteRepo.mock.calls).toEqual([['koala-bo', 'shop-p1'], ['koala-bo', 'tree-t1'], ['koala-bo', 'research-c1']]);
  });

  it('removes nothing and says so once its workspaces are gone, so the sweep that asks again can end', async () => {
    expect(await steps().RemoveProjectWorkspacesActivity({ projectId: 'p1' })).toBe(0);
    expect(kube.mock.calls).toEqual([[['get', 'namespace', 'koala-run-tree-t1', 'koala-run-conversation-c1', '--ignore-not-found', '-o', 'name']]]);
  });

  it('refuses to go on when the cluster would not say or delete the workspaces, and has none to delete for a project without trees', async () => {
    kube.mockResolvedValue({ stdout: '', stderr: 'forbidden', exitCode: 1 });
    await expect(steps().RemoveProjectWorkspacesActivity({ projectId: 'p1' })).rejects.toThrow('the project\'s workspaces could not be read: forbidden');
    kube.mockImplementation(async (args) => (args[0] === 'get' ? { stdout: 'namespace/koala-run-tree-t1\n', stderr: '', exitCode: 0 } : { stdout: '', stderr: 'forbidden', exitCode: 1 }));
    await expect(steps().RemoveProjectWorkspacesActivity({ projectId: 'p1' })).rejects.toThrow('the project\'s workspaces could not be deleted: forbidden');
    kube.mockReset();
    kube.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
    await db.projects.saveProject({ id: 'p3', name: 'bare', ownerId: 'bo', appType: 'gitapp', createdAt: at });
    expect(await steps().RemoveProjectWorkspacesActivity({ projectId: 'p3' })).toBe(0);
    expect(await steps().RemoveProjectWorkspacesActivity({ projectId: 'nope' })).toBe(0);
    expect(kube).not.toHaveBeenCalled();
  });

  it('deletes only the project\'s own repository when the person has no Gitea account', async () => {
    await db.projects.saveGiteaAccount({ ownerId: 'bo', username: 'koala-bo', passwordEnc: 'x', createdAt: at });
    await db.projects.saveProject({ id: 'p4', name: 'solo', ownerId: 'cy', giteaOwner: 'koala-cy', giteaRepo: 'solo', appType: 'gitapp', createdAt: at });
    expect(await steps().RemoveProjectRepositoriesActivity({ projectId: 'p4' })).toEqual(['koala-cy/solo']);
  });

  it('removes the project\'s webhook, so a push to its code builds nothing', async () => {
    const webhooks = { unhook: mockFn<(projectId: string) => Promise<number>>().mockResolvedValue(1) };
    expect(await steps({ webhooks }).RemoveProjectWebhookActivity({ projectId: 'p1' })).toBe(1);
    expect(webhooks.unhook).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('removes the project\'s secrets through the secrets service', async () => {
    expect(await steps().RemoveProjectSecretsActivity({ projectId: 'p2' })).toEqual({ workspace: true, readers: 1 });
  });

  it('removes everything the project keeps as its owner, and nothing for a project that is not there', async () => {
    expect(await steps().RemoveProjectFilesActivity({ projectId: 'p1' })).toBe(3);
    expect(files.removeProjectFiles).toHaveBeenCalledExactlyOnceWith('bo', 'p1');
    expect(await steps().RemoveProjectFilesActivity({ projectId: 'nope' })).toBe(0);
    expect(files.removeProjectFiles).toHaveBeenCalledOnce();
  });

  it('deletes its records, unlinks what only mentions it, and leaves the other project whole', async () => {
    const removed = await steps().RemoveProjectRecordsActivity({ projectId: 'p1' });

    expect(removed).toMatchObject({ trees: 1, branches: 1, leaves: 1, conversations: 1, 'trees unlinked': 1, pipelineRuns: 1, 'conversations unlinked': 1, projects: 1 });
    expect((await db.projects.getProjects()).map((project) => project.id)).toEqual(['p2']);
    expect((await db.projects.getTrees()).map((tree) => [tree.id, tree.projectIds])).toEqual([['t2', ['p2']]]);
    expect((await db.projects.getTasks('bo')).map((task) => task.id)).toEqual([]);
    expect(await db.engine.getConversation('bo', 'c1')).toBeUndefined();
    expect((await db.engine.getConversation('bo', 'c2'))?.projectId).toBeUndefined();
    expect((await db.projects.getLeaves())).toEqual([]);
    expect((await db.releases.getPipelineRuns()).map((run) => run.id)).toEqual(['r2']);
  });

  it('removes what its releases\' browser tests kept, and nothing of another project\'s', async () => {
    for (const [id, projectId] of [['rel1', 'p1'], ['rel2', 'p2']] as const) {
      await db.releases.saveOdooRelease({ id, ownerId: 'bo', projectId, pipelineRunId: 'x', commit: 'c', image: 'i:t', state: 'preview', host: 'h', startedAt: at, updatedAt: at });
    }
    artifacts.removeRun.mockResolvedValue(3);
    const removed = await steps({ artifacts }).RemoveProjectRecordsActivity({ projectId: 'p1' });
    expect(removed).toMatchObject({ artifacts: 3 });
    expect(artifacts.removeRun.mock.calls).toEqual([['bo', 'rel1']]);
  });

  it('plans the destroy of each app built from it, on the app\'s own cluster and namespace, and deletes the app\'s record with the rest', async () => {
    await db.infrastructure.saveDeploymentInfo({ id: 'odoo-p1', name: 'shop-p1', clusterId: 'system', strategy: 'helm', appType: 'odoo-project', namespace: 'shop-p1-1a2b3c', ownerId: 'bo', gitappProjectId: 'p1', status: 'running' });
    await db.infrastructure.saveDeploymentInfo({ id: 'odoo-p2', name: 'shop-p2', clusterId: 'system', strategy: 'helm', appType: 'odoo-project', ownerId: 'bo', gitappProjectId: 'p2', status: 'running' });

    const planned = await steps().RemoveProjectAppsActivity({ projectId: 'p1', removalId: 'delete-project-p1' });
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({
      deploymentId: 'odoo-p1',
      taskQueue: 'cluster-ops-queue',
      args: { name: 'shop-p1', clusterId: 'system', clusterName: 'koala', strategy: 'helm', logFile: '/logs/destroy.log', appType: 'odoo-project', namespace: 'shop-p1-1a2b3c', reach: { clusterId: 'system', kind: 'koala' } },
    });
    expect(planned[0]!.workflowId).toBe('app-destroy-odoo-p1-delete-project-p1');
    const unmarked = (await db.infrastructure.getDeployments()).find((deployment) => deployment.id === 'odoo-p1');
    expect(unmarked, 'an app keeps its own state until its destroy has started, so one never reached is never left destroying').toMatchObject({ status: 'running' });
    expect(unmarked).not.toHaveProperty('temporalWorkflowId');
    await steps().AppDestroyStartedActivity({ deploymentId: 'odoo-p1', workflowId: planned[0]!.workflowId, logFile: planned[0]!.args.logFile });
    expect((await db.infrastructure.getDeployments()).find((deployment) => deployment.id === 'odoo-p1')).toMatchObject({ status: 'destroying', temporalWorkflowId: planned[0]!.workflowId, lastLogPath: '/logs/destroy.log', followedFor: { workflowId: planned[0]!.workflowId, action: 'app-destroy' } });

    expect(await steps().RemoveProjectRecordsActivity({ projectId: 'p1' })).toMatchObject({ deployments: 1 });
    expect((await db.infrastructure.getDeployments()).map((deployment) => deployment.id)).toEqual(['odoo-p2']);
  });

  it('drops an ask the app was waiting on when its destroy starts, so the ask is never started over the removal', async () => {
    await db.infrastructure.saveDeploymentInfo({ id: 'odoo-p1', name: 'shop-p1', clusterId: 'system', strategy: 'helm', appType: 'odoo-project', ownerId: 'bo', gitappProjectId: 'p1', status: 'running', generation: 2, asked: { action: 'app-resize', generation: 3, at: 't', logPath: '/l', newStorage: { data: '2Gi' } } });
    await steps().AppDestroyStartedActivity({ deploymentId: 'odoo-p1', workflowId: 'app-destroy-odoo-p1-r', logFile: '/logs/destroy.log' });
    const started = (await db.infrastructure.getDeployments()).find((deployment) => deployment.id === 'odoo-p1');
    expect(started).toMatchObject({ status: 'destroying', temporalWorkflowId: 'app-destroy-odoo-p1-r', generation: 3 });
    expect(started).not.toHaveProperty('asked');
  });

  it('plans nothing for a project with no app, or one that is gone', async () => {
    expect(await steps().RemoveProjectAppsActivity({ projectId: 'p1', removalId: 'r' })).toEqual([]);
    expect(await steps().RemoveProjectAppsActivity({ projectId: 'nope', removalId: 'r' })).toEqual([]);
  });

  it('finds nothing to do for a project already gone', async () => {
    await db.projects.saveProject({ id: 'p9', name: 'x', ownerId: 'bo', appType: 'gitapp', createdAt: at });
    expect(await steps().RemoveProjectRecordsActivity({ projectId: 'nope' })).toEqual({});
    expect(await steps().RemoveProjectRepositoriesActivity({ projectId: 'nope' })).toEqual([]);
    expect(await steps().RemoveProjectFilesActivity({ projectId: 'nope' })).toBe(0);
  });
});

describe('planning the destroy of apps', () => {
  it('names a workflow for each app asked about, with its cluster found by id, and skips the rest', async () => {
    const deployments = [
      { id: 'a', name: 'one', clusterId: 'system', strategy: 'helm', appType: 'wordpress', status: 'running', deploymentId: 'one1' },
      { id: 'b', name: 'two', clusterId: 'gone', strategy: 'helm', appType: 'wordpress', status: 'running', deploymentId: 'two2' },
    ] as never[];
    const planned = await planAppDestroys(deployments, ['b'], { clusterById: async (id: string) => ({ id, name: id }) as never, handOver: async (clusterId: string) => ({ clusterId, reach: { clusterId, kind: 'koala' as const } }), logFile: () => '/l', taskQueue: 'q' }, 'removal-1');
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({ deploymentId: 'b', taskQueue: 'q', args: { reach: { clusterId: 'gone', kind: 'koala' } } });
    expect(planned[0]!.workflowId).toBe('app-destroy-b-removal-1');
  });

  it('hands a machine\'s app over as the machine to start, naming the app that leaves it, and no reach', async () => {
    const deployments = [{ id: 'books', name: 'books', clusterId: 'machine-desk', strategy: 'native', appType: 'nginx', status: 'running', deploymentId: 'books1' }] as never[];
    const planned = await planAppDestroys(deployments, ['books'], {
      clusterById: async () => ({ id: 'machine-desk', name: 'desk', provider: 'machine', machineId: 'desk', status: 'stopped' }) as never,
      handOver: async (clusterId) => ({ clusterId, machine: { deviceId: 'desk' } }),
      logFile: () => '/l',
      taskQueue: 'q',
    }, 'removal-1');
    expect(planned[0]!.args).toMatchObject({ clusterId: 'machine-desk', clusterName: 'desk', machine: { deviceId: 'desk', leaving: 'books' } });
    expect(planned[0]!.args).not.toHaveProperty('reach');
    expect(planned[0]!.args).not.toHaveProperty('provider');
  });

  it('plans nothing, and says why, for an app whose cluster cannot be reached', async () => {
    const deployments = [{ id: 'b', name: 'two', clusterId: 'old', strategy: 'helm', status: 'running' }] as never[];
    const unreachable = Object.assign(new Error('old is a k3d cluster, and every cluster Koala reaches is a machine\'s'), { name: 'ClusterUnreachable' });
    await expect(planAppDestroys(deployments, ['b'], { clusterById: async () => undefined, handOver: async () => { throw unreachable; }, logFile: () => '/l', taskQueue: 'q' }, 'removal-1'))
      .rejects.toThrow('every cluster Koala reaches is a machine\'s');
  });
});
