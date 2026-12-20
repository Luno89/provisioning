import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { projectsRouter } from './projects.js';
import { mountRouter, type Harness, TEST_USER } from '../../platform/routes/test-harness.js';
import { allowed, clusterResource } from '../../platform/lib/permissions.js';
import { projectReachIn } from '../lib/project-reach.js';
import type { Database } from '../../platform/lib/db-interface.js';
import type { ClusterMetadata, PipelineRunMetadata, ProjectMetadata } from '../../platform/lib/types.js';
import type { GiteaService } from '../services/GiteaService.js';
import { ProjectRepoService } from '../services/ProjectRepoService.js';
import { unexpectedRefusals } from '../testing/project-repo-behaviour.js';
import { koalasClusterFor } from '../lib/project-shipping.js';
import { hereFrom } from '../../infrastructure/lib/cluster-places.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import { GROVE_CHANGED, notifyGroveChanged } from '../../engine-host/temporal/stream-worker.js';
import { browserSocket, closedAfterEach, hearing, servedBrowserSockets } from '../../machines/testing/wiring-world.js';

const project = {
  id: 'proj-1',
  name: 'demo',
  giteaOwner: 'acme',
  giteaRepo: 'demo',
  ownerId: TEST_USER.id,
  appType: 'gitapp',
  createdAt: '2026-01-01T00:00:00Z',
};

function giteaServiceStub(commit: { message: string } | null) {
  return {
    getCommit: async (_owner: string, _repo: string, _sha: string) => commit,
  };
}

const unused = (): never => { throw new Error('not used by this test'); };

const koalasCluster: ClusterMetadata = { id: 'machine-koala', name: 'koala', machineId: 'koala', status: 'healthy', ownerId: TEST_USER.id };

async function mountWithGitea(gitea: Pick<GiteaService, 'getCommit'>): Promise<Harness> {
  return mountRouter({
    prefix: '/api/projects',
    router: (db: Database) => projectsRouter({
      db,
      changed: unused,
      giteaService: gitea,
      projectRepoService: { createProject: unused },
      temporalBridge: { promoteProjectBuild: unused, askBuildAgain: unused, withdrawBuild: unused },
      clusterService: { getById: unused },
      projectReach: projectReachIn(db.projects),
    }),
  });
}

async function mountForCreate(defaultCluster?: string, over: { db?: Database; changed?: (ownerId: string) => void } = {}): Promise<Harness> {
  return mountRouter({
    prefix: '/api/projects',
    db: over.db,
    router: (db: Database) => projectsRouter({
      changed: over.changed ?? (() => undefined),
      db,
      giteaService: { getCommit: unused },
      temporalBridge: { promoteProjectBuild: unused, askBuildAgain: unused, withdrawBuild: unused },
      projectRepoService: new ProjectRepoService(db, {
        passwordWorks: async () => true,
        findRepo: async (owner: string, name: string) => ({ owner, name }),
        createRepoForUser: async () => ({}),
        replaceWebhook: async () => undefined,
        seedTemplate: async () => [],
      } as never, 'a'.repeat(64) as never, async (id) => `http://10.0.0.5:3001/webhooks/gitea/${id}`, { defaultCluster, refusals: unexpectedRefusals }),
      clusterService: {
        getById: async (id, principal, action = 'see') => {
          const found = id === koalasCluster.id ? koalasCluster : (await db.infrastructure.getClusters()).find((entry) => entry.id === id);
          return found && allowed(principal, action, clusterResource(found)) ? found : undefined;
        },
      },
      projectReach: projectReachIn(db.projects),
    }),
  });
}

describe('GET /:id/runs commit-message enrichment', () => {
  it('fetches the commit message from Gitea and persists it for next time', async () => {
    const harness = await mountWithGitea(giteaServiceStub({ message: 'Fix the thing\n\nlonger body' }));
    await harness.db.projects.saveProjectInfo(project);
    await harness.db.releases.savePipelineRunInfo({
      id: 'run-1', projectId: project.id, commitSha: 'abc123', ref: 'main',
      status: 'succeeded', startedAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.get<PipelineRunMetadata[]>(harness.url(`/api/projects/${project.id}/runs`));
    expect(res.data).toHaveLength(1);
    expect(res.data[0]?.commitMessage).toBe('Fix the thing\n\nlonger body');

    const persisted = (await harness.db.releases.getPipelineRuns()).find((r) => r.id === 'run-1');
    expect(persisted?.commitMessage).toBe('Fix the thing\n\nlonger body');

    await harness.close();
  });

  it('does not re-fetch a commit message the run already has', async () => {
    let calls = 0;
    const gitea = {
      getCommit: async () => { calls += 1; return { message: 'should not be used' }; },
    };
    const harness = await mountWithGitea(gitea);
    await harness.db.projects.saveProjectInfo(project);
    await harness.db.releases.savePipelineRunInfo({
      id: 'run-1', projectId: project.id, commitSha: 'abc123', ref: 'main',
      status: 'succeeded', startedAt: '2026-01-01T00:00:00Z', commitMessage: 'Already known',
    });

    const res = await axios.get<PipelineRunMetadata[]>(harness.url(`/api/projects/${project.id}/runs`));
    expect(res.data[0]?.commitMessage).toBe('Already known');
    expect(calls).toBe(0);

    await harness.close();
  });

  it('keeps the run in the list even if Gitea fails to answer', async () => {
    const gitea = { getCommit: async () => { throw new Error('gitea unreachable'); } };
    const harness = await mountWithGitea(gitea);
    await harness.db.projects.saveProjectInfo(project);
    await harness.db.releases.savePipelineRunInfo({
      id: 'run-1', projectId: project.id, commitSha: 'abc123', ref: 'main',
      status: 'succeeded', startedAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.get<PipelineRunMetadata[]>(harness.url(`/api/projects/${project.id}/runs`));
    expect(res.data).toHaveLength(1);
    expect(res.data[0]?.commitMessage).toBeUndefined();

    await harness.close();
  });
});

describe('POST / — execution target', () => {
  it('persists executionTarget when the device belongs to the requesting user', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), {
      name: 'demo', giteaRepo: 'demo', executionTargetDeviceId: 'dev-1',
    });

    expect(res.status).toBe(201);
    expect(res.data.executionTarget).toEqual({ kind: 'local-device', deviceId: 'dev-1' });

    await harness.close();
  });

  it('refuses a device that does not belong to the requesting user', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: 'someone-else', name: 'Not mine', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    await expect(axios.post(harness.url('/api/projects'), {
      name: 'demo', giteaRepo: 'demo', executionTargetDeviceId: 'dev-1',
    })).rejects.toMatchObject({ response: { status: 400 } });

    expect(await harness.db.projects.getProjects()).toHaveLength(0);

    await harness.close();
  });

  it('leaves executionTarget unset when no device is chosen — the K8s sandbox stays the default', async () => {
    const harness = await mountForCreate();

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), { name: 'demo', giteaRepo: 'demo' });

    expect(res.status).toBe(201);
    expect(res.data.executionTarget).toBeUndefined();

    await harness.close();
  });

  it('accepts and persists valid egress hints alongside a local device', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), {
      name: 'demo', giteaRepo: 'demo', executionTargetDeviceId: 'dev-1',
      executionTargetEgress: [{ host: 'registry.npmjs.org', ports: [443] }],
    });

    expect(res.status).toBe(201);
    expect(res.data.executionTarget).toEqual({
      kind: 'local-device', deviceId: 'dev-1', egress: [{ host: 'registry.npmjs.org', ports: [443] }],
    });

    await harness.close();
  });

  it('refuses an egress rule that is not a valid hostname', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    await expect(axios.post(harness.url('/api/projects'), {
      name: 'demo', giteaRepo: 'demo', executionTargetDeviceId: 'dev-1',
      executionTargetEgress: [{ host: 'not a host' }],
    })).rejects.toMatchObject({ response: { status: 400 } });

    expect(await harness.db.projects.getProjects()).toHaveLength(0);

    await harness.close();
  });

  it('ignores egress hints entirely when no local device is chosen', async () => {
    const harness = await mountForCreate();

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), {
      name: 'demo', giteaRepo: 'demo', executionTargetEgress: [{ host: 'registry.npmjs.org' }],
    });

    expect(res.status).toBe(201);
    expect(res.data.executionTarget).toBeUndefined();

    await harness.close();
  });

  it('refuses a device already claimed by another project', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });
    await harness.db.projects.saveProjectInfo({
      ...project, id: 'proj-existing', executionTarget: { kind: 'local-device', deviceId: 'dev-1' },
    });

    await expect(axios.post(harness.url('/api/projects'), {
      name: 'demo2', giteaRepo: 'demo2', executionTargetDeviceId: 'dev-1',
    })).rejects.toMatchObject({ response: { status: 409 } });

    await harness.close();
  });

  it('allows a second project on the same device at a different subfolder', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });
    await harness.db.projects.saveProjectInfo({
      ...project, id: 'proj-existing', executionTarget: { kind: 'local-device', deviceId: 'dev-1', path: 'apps/one' },
    });

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), {
      name: 'demo2', giteaRepo: 'demo2', executionTargetDeviceId: 'dev-1', executionTargetPath: 'apps/two',
    });

    expect(res.status).toBe(201);
    expect(res.data.executionTarget).toEqual({ kind: 'local-device', deviceId: 'dev-1', path: 'apps/two' });

    await harness.close();
  });

  it('still refuses the same device and the same subfolder', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });
    await harness.db.projects.saveProjectInfo({
      ...project, id: 'proj-existing', executionTarget: { kind: 'local-device', deviceId: 'dev-1', path: 'apps/one' },
    });

    await expect(axios.post(harness.url('/api/projects'), {
      name: 'demo2', giteaRepo: 'demo2', executionTargetDeviceId: 'dev-1', executionTargetPath: 'apps/one',
    })).rejects.toMatchObject({ response: { status: 409 } });

    await harness.close();
  });

  it('creates a project with no repo at all when running on a local device', async () => {
    const harness = await mountForCreate();
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), {
      name: 'local-only', executionTargetDeviceId: 'dev-1',
    });

    expect(res.status).toBe(201);
    expect(res.data.giteaRepo).toBe('');
    expect(res.data.appType).toBe('local');
    expect(res.data.executionTarget).toEqual({ kind: 'local-device', deviceId: 'dev-1' });

    await harness.close();
  });

  it('refuses a project with neither a repo nor a device', async () => {
    const harness = await mountForCreate();

    await expect(axios.post(harness.url('/api/projects'), {
      name: 'nothing',
    })).rejects.toMatchObject({ response: { status: 400 } });

    await harness.close();
  });
});

describe('POST / — who hears of a new project', () => {
  const closers = closedAfterEach();
  const onAProject = { id: 'bo', email: 'bo@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: 'then' };
  const signedIn = (cookie: string | undefined) => {
    if (cookie === 'session=owner') return { user: { ...onAProject, id: TEST_USER.id, email: TEST_USER.email }, principal: { kind: 'person' as const, id: TEST_USER.id, claims: [{ role: 'person' as const }, { role: 'instance-owner' as const }] }, sessionId: 'owner-session', sessionAt: 0 };
    if (cookie === 'session=bo') return { user: onAProject, principal: { kind: 'person' as const, id: 'bo', claims: [{ role: 'person' as const }, { role: 'collaborator' as const, project: 'p-shared' }] }, sessionId: 'bo-session', sessionAt: 0 };
    return undefined;
  };

  it('tells the owner\'s open pages and those of the people on the owner\'s projects, so their lists read it', async () => {
    const db = await testDatabase();
    const { io, url } = await servedBrowserSockets(db, signedIn, TEST_USER.id, closers);
    const owner = hearing<unknown>(await browserSocket(url, 'session=owner', closers), GROVE_CHANGED);
    const collaborator = hearing<unknown>(await browserSocket(url, 'session=bo', closers), GROVE_CHANGED);
    const harness = await mountForCreate(undefined, { db, changed: notifyGroveChanged(io) });
    closers.push(harness.close);

    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), { name: 'shared-later', giteaRepo: 'shared-later' });

    expect(res.status).toBe(201);
    expect(await owner.saidTimes(1)).toEqual([{}]);
    expect(await collaborator.saidTimes(1)).toEqual([{}]);
  });
});

describe('PATCH /:id — execution target', () => {
  it('lets an existing project pick up a registered device', async () => {
    const harness = await mountForCreate();
    await harness.db.projects.saveProjectInfo(project);
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.patch<ProjectMetadata>(harness.url(`/api/projects/${project.id}`), {
      executionTargetDeviceId: 'dev-1',
    });

    expect(res.status).toBe(200);
    expect(res.data.executionTarget).toEqual({ kind: 'local-device', deviceId: 'dev-1' });

    await harness.close();
  });

  it('reverts to the sandboxed cluster when the device is cleared', async () => {
    const harness = await mountForCreate();
    await harness.db.projects.saveProjectInfo({
      ...project, executionTarget: { kind: 'local-device', deviceId: 'dev-1' },
    });

    const res = await axios.patch<ProjectMetadata>(harness.url(`/api/projects/${project.id}`), {
      executionTargetDeviceId: '',
    });

    expect(res.status).toBe(200);
    expect(res.data.executionTarget).toEqual({ kind: 'k8s' });

    await harness.close();
  });

  it('refuses a device already claimed by a different project', async () => {
    const harness = await mountForCreate();
    await harness.db.projects.saveProjectInfo(project);
    await harness.db.projects.saveProjectInfo({
      ...project, id: 'proj-other', giteaRepo: 'other', executionTarget: { kind: 'local-device', deviceId: 'dev-1' },
    });
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    await expect(axios.patch(harness.url(`/api/projects/${project.id}`), {
      executionTargetDeviceId: 'dev-1',
    })).rejects.toMatchObject({ response: { status: 409 } });

    await harness.close();
  });

  it('lets a project keep the device it already has', async () => {
    const harness = await mountForCreate();
    await harness.db.projects.saveProjectInfo({
      ...project, executionTarget: { kind: 'local-device', deviceId: 'dev-1' },
    });
    await harness.db.machines.saveLocalAgentDevice({
      id: 'dev-1', ownerId: TEST_USER.id, name: 'My Laptop', rootDir: '/x',
      tokenHash: 'irrelevant', createdAt: '2026-01-01T00:00:00Z',
    });

    const res = await axios.patch<ProjectMetadata>(harness.url(`/api/projects/${project.id}`), {
      executionTargetDeviceId: 'dev-1', executionApproval: 'auto',
    });

    expect(res.status).toBe(200);
    expect(res.data.executionTarget).toEqual({ kind: 'local-device', deviceId: 'dev-1' });
    expect(res.data.executionApproval).toBe('auto');

    await harness.close();
  });

  it('404s for a project that is not the requesting user\'s', async () => {
    const harness = await mountForCreate();
    await harness.db.projects.saveProjectInfo({ ...project, ownerId: 'someone-else' });

    await expect(axios.patch(harness.url(`/api/projects/${project.id}`), {
      executionTargetDeviceId: 'dev-1',
    })).rejects.toMatchObject({ response: { status: 404 } });

    await harness.close();
  });
});

describe('POST / — where it deploys', () => {
  it('leaves a project with no cluster to go to where Koala runs in none and none is picked, rather than naming one', async () => {
    const harness = await mountForCreate();
    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), { name: 'demo', giteaRepo: 'demo' });
    expect(res.status).toBe(201);
    expect(res.data.targetClusterId).toBeUndefined();
    expect((await harness.db.projects.getProjects()).find((entry) => entry.id === res.data.id)).not.toHaveProperty('targetClusterId');
    await harness.close();
  });

  it('sends it to the cluster of the machine Koala runs on, on an instance', async () => {
    const harness = await mountForCreate(koalasClusterFor(hereFrom({ INSTANCE_MACHINE_ID: 'koalas-machine' }, false)));
    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), { name: 'demo', giteaRepo: 'demo' });
    expect(res.status).toBe(201);
    expect(res.data.targetClusterId).toBe('machine-koalas-machine');
    expect((await harness.db.projects.getProjects()).find((entry) => entry.id === res.data.id)?.targetClusterId).toBe('machine-koalas-machine');
    await harness.close();
  });

  it('keeps the cluster the person picked, when it is theirs, and refuses someone else\'s', async () => {
    const harness = await mountForCreate();
    await harness.db.infrastructure.saveCluster({ id: 'my-machine', name: 'my-machine', machineId: 'my-machine', status: 'healthy', ownerId: TEST_USER.id });
    await harness.db.infrastructure.saveCluster({ id: 'their-machine', name: 'their-machine', machineId: 'their-machine', status: 'healthy', ownerId: 'someone-else' });
    const res = await axios.post<ProjectMetadata>(harness.url('/api/projects'), { name: 'demo', giteaRepo: 'demo', targetClusterId: 'my-machine' });
    expect(res.data.targetClusterId).toBe('my-machine');
    const theirs = await axios.post<{ error?: string }>(harness.url('/api/projects'), { name: 'other', giteaRepo: 'other', targetClusterId: 'their-machine' }, { validateStatus: () => true });
    expect([theirs.status, theirs.data.error]).toEqual([400, 'Deploy to one of your own clusters.']);
    await harness.close();
  });
});
