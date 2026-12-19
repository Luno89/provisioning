import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activityFailed, ran, resetTemporal, temporal } from './testing/workflow-api.js';
import type { AppToDestroy } from '../activities/app-destroy-started.js';
import type { DeletionProgress } from '../projects/lib/project-deletion.js';
import { startedFor } from '../platform/lib/workflow-owner.js';

vi.mock('@temporalio/workflow', async () => (await import('./testing/workflow-api.js')).workflowApi);

const { DeleteProjectWorkflow } = await import('./DeleteProjectWorkflow.js');
const { DeleteAccountWorkflow } = await import('./DeleteAccountWorkflow.js');

const appNamed = (name: string): AppToDestroy => ({
  deploymentId: name,
  workflowId: `app-destroy-${name}`,
  taskQueue: 'cluster-ops-queue',
  args: { name, deploymentRecordId: name, clusterId: 'machine-desk', clusterName: 'desk', strategy: 'native', appType: 'wordpress', logFile: `/logs/${name}.log` },
});

const told = (): DeletionProgress[] => temporal.called
  .filter((call) => call.activity === 'ProjectDeletionChangedActivity' || call.activity === 'AccountDeletionChangedActivity')
  .map((call) => (call.args[0] as { progress: DeletionProgress }).progress);

const lastTold = (): DeletionProgress | undefined => told().at(-1);

describe('deleting a project', () => {
  const sweeps: Array<{ open: never[]; apps: number; workspaces: number; secrets: number }> = [];
  const appsFound: AppToDestroy[][] = [];

  beforeEach(() => {
    resetTemporal();
    temporal.workflowId = 'project-removal-p1';
    temporal.searchAttributes = startedFor('u1').typedSearchAttributes;
    sweeps.splice(0, sweeps.length, { open: [], apps: 0, workspaces: 0, secrets: 0 });
    appsFound.splice(0, appsFound.length, [appNamed('shop'), appNamed('blog')]);
    temporal.answers = {
      StopProjectWorkActivity: () => [],
      TellRootProjectDeletedActivity: () => ({ told: 'root' }),
      RemoveProjectWebhookActivity: () => undefined,
      RemoveProjectAppsActivity: () => appsFound.shift() ?? [],
      AppDestroyStartedActivity: () => undefined,
      RemoveProjectWorkspacesActivity: () => 2,
      RemoveProjectSecretsActivity: () => ({ workspace: true, readers: 1 }),
      SweepProjectActivity: () => sweeps.shift() ?? { open: [], apps: 0, workspaces: 0, secrets: 0 },
      ArchiveProjectActivity: () => ({ keptUntil: '2027-01-10T00:00:00.000Z' }),
      RemoveProjectRepositoriesActivity: () => ['u1/shop'],
      RemoveProjectFilesActivity: () => 4,
      RemoveProjectRecordsActivity: () => ({ projects: 1, conversations: 3 }),
      ProjectDeletionChangedActivity: () => undefined,
      EngineGroveChangedActivity: () => undefined,
    };
  });

  it('removes its apps one at a time, each as its own removal named on the app, then everything else, and tells its owner each step until it is deleted', async () => {
    const removed = await DeleteProjectWorkflow({ projectId: 'p1', mode: 'permanent' });
    expect(removed).toEqual({ stopped: [], restarted: [], apps: 2, sweeps: 1, archived: false, repositories: ['u1/shop'], files: 4, records: { projects: 1, conversations: 3 } });
    expect(temporal.children.map((child) => [child.workflow, child.workflowId, child.taskQueue])).toEqual([
      ['executeDestroyAppWorkflow', 'app-destroy-shop', 'cluster-ops-queue'],
      ['executeDestroyAppWorkflow', 'app-destroy-blog', 'cluster-ops-queue'],
    ]);
    expect(temporal.called.filter((call) => call.activity === 'AppDestroyStartedActivity').map((call) => call.args[0])).toEqual([
      { deploymentId: 'shop', workflowId: 'app-destroy-shop', logFile: '/logs/shop.log' },
      { deploymentId: 'blog', workflowId: 'app-destroy-blog', logFile: '/logs/blog.log' },
    ]);
    expect(temporal.called.find((call) => call.activity === 'RemoveProjectAppsActivity')?.args[0]).toEqual({ projectId: 'p1', mode: 'permanent', removalId: 'project-removal-p1' });
    expect(lastTold()).toMatchObject({ phase: 'deleted', parts: { apps: { state: 'deleted', deleted: 2 }, workspaces: { deleted: 2 }, secrets: { deleted: 2 }, repositories: { deleted: 1 }, files: { deleted: 4 }, records: { deleted: 4 } } });
    expect(told().some((progress) => progress.parts.apps?.state === 'deleting' && progress.parts.apps.left === 1 && progress.parts.apps.deleted === 1)).toBe(true);
    expect(ran().at(-1)).toBe('EngineGroveChangedActivity');
  });

  it('tells root once its work has stopped, before anything is removed, and a deletion begun before it told root replays as it ran', async () => {
    await DeleteProjectWorkflow({ projectId: 'p1', mode: 'permanent' });
    expect(ran().slice(0, 3)).toEqual(['StopProjectWorkActivity', 'TellRootProjectDeletedActivity', 'RemoveProjectWebhookActivity']);
    temporal.called.splice(0);
    appsFound.push([]);
    temporal.unpatched.add('project-people-told-at-root');
    await DeleteProjectWorkflow({ projectId: 'p1', mode: 'permanent' });
    expect(ran()).not.toContain('TellRootProjectDeletedActivity');
  });

  it('sweeps again until a pass finds nothing, removing an app that arrived while it deleted', async () => {
    sweeps.splice(0, sweeps.length, { open: [], apps: 1, workspaces: 1, secrets: 0 }, { open: [], apps: 0, workspaces: 0, secrets: 0 });
    appsFound.push([appNamed('late')]);
    const removed = await DeleteProjectWorkflow({ projectId: 'p1', mode: 'permanent' });
    expect(removed).toMatchObject({ apps: 3, sweeps: 2 });
    expect(temporal.children.map((child) => child.workflowId)).toEqual(['app-destroy-shop', 'app-destroy-blog', 'app-destroy-late']);
    expect(lastTold()).toMatchObject({ parts: { apps: { deleted: 3 }, workspaces: { deleted: 3 } } });
  });

  it('archives a project kept for later instead of removing its repositories, files and records, saying until when', async () => {
    const removed = await DeleteProjectWorkflow({ projectId: 'p1', mode: 'archive' });
    expect(removed).toMatchObject({ archived: true, repositories: [], files: 0, records: {} });
    expect(ran()).not.toContain('RemoveProjectRepositoriesActivity');
    expect(lastTold()).toMatchObject({ phase: 'archived', keptUntil: '2027-01-10T00:00:00.000Z' });
  });

  it('shows the deletion stuck on what failed, innermost reason first, and fails', async () => {
    temporal.answers.RemoveProjectFilesActivity = () => { throw activityFailed('MinIO answered 503'); };
    await expect(DeleteProjectWorkflow({ projectId: 'p1', mode: 'permanent' })).rejects.toThrow('Activity task failed');
    expect(lastTold()).toMatchObject({ phase: 'deleting', problem: 'MinIO answered 503' });
  });

  it('tells nobody of a deletion started with no owner', async () => {
    temporal.searchAttributes = [];
    await DeleteProjectWorkflow({ projectId: 'p1', mode: 'permanent' });
    expect(ran()).not.toContain('ProjectDeletionChangedActivity');
    expect(ran()).not.toContain('EngineGroveChangedActivity');
  });
});

describe('removing an account\'s apps', () => {
  beforeEach(() => {
    resetTemporal();
    temporal.workflowId = 'account-removal-u1';
    const appsFound = [[appNamed('shop'), appNamed('blog')]];
    temporal.answers = {
      MarkAccountRemovingActivity: () => undefined,
      StopAccountWorkActivity: () => [],
      RemoveAccountProjectsActivity: () => [],
      RemoveAccountRepositoriesActivity: () => true,
      RemoveAccountAppsActivity: () => appsFound.shift() ?? [],
      AppDestroyStartedActivity: () => undefined,
      RemoveAccountWorkspacesActivity: () => '',
      RemoveAccountSecretsActivity: () => 0,
      RemoveAccountMeshActivity: () => ({ devices: 1, user: true }),
      RemoveAccountRecordsActivity: () => ({ users: 1 }),
      AccountDeletionChangedActivity: () => undefined,
    };
  });

  it('removes each of the account\'s apps as its own removal, counting them, and tells root each one when root asked', async () => {
    const removed = await DeleteAccountWorkflow({ ownerId: 'u1', toRoot: true });
    expect(removed).toMatchObject({ apps: 2, meshDevices: 1, repositories: true });
    expect(temporal.children.map((child) => child.workflowId)).toEqual(['app-destroy-shop', 'app-destroy-blog']);
    expect(temporal.called.find((call) => call.activity === 'RemoveAccountAppsActivity')?.args[0]).toEqual({ ownerId: 'u1', toRoot: true, removalId: 'account-removal-u1' });
    expect(told().some((progress) => progress.parts.apps?.state === 'deleting' && progress.parts.apps.left === 2)).toBe(true);
    expect(lastTold()).toMatchObject({ phase: 'deleted', parts: { apps: { state: 'deleted', deleted: 2 } } });
  });

  it('counts the apps it removed without telling root when root did not ask', async () => {
    const removed = await DeleteAccountWorkflow({ ownerId: 'u1' });
    expect(removed).toMatchObject({ apps: 2 });
    expect(ran()).not.toContain('AccountDeletionChangedActivity');
  });
});
