import { describe, expect, it } from 'vitest';
import { matches, mock } from 'vitest-mock-extended';
import type { Server as SocketServer } from 'socket.io';
import type { ClusterMetadata, DeploymentMetadata, Principal } from '../../platform/index.js';
import { http, HttpResponse, interceptHttp } from '@koala/engine-core/testing/http';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { CapacityError } from '../lib/cluster-capacity.js';
import { DeployRequestProblem } from '../lib/deploy-request.js';
import { DependencyDownError } from '../../platform/lib/dependencies.js';
import { AppStackUnknown } from '../lib/deployment-id.js';
import { UnreadableCredential } from '../services/CredentialService.js';
import type { AppExposureService } from '../services/AppExposureService.js';
import type { AppService } from '../services/AppService.js';
import type { ClusterService } from '../services/ClusterService.js';
import type { TemporalBridge, WorkflowDeal } from '../services/TemporalBridge.js';
import { ChatTemplateUnread, type ToolCallParsers } from '../../models/index.js';
import { AppOAuthClientError, AppOAuthClients } from '../../instances/index.js';
import { DependencyStates } from '../../platform/services/DependencyStates.js';
import { deploymentsRouter } from './deployments.js';
import { JELLYFIN_SPEC } from '../lib/app-spec.js';
import { AppBusy } from '../lib/app-jobs.js';
import { AppJobRefused } from '../services/AppJobs.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import { PERSON, routesInProcess, type RouteAnswer } from '../../platform/testing/routes.js';

const server = interceptHttp();

const deployment = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({ id: 'd1', name: 'odoo', appType: 'odoo', clusterId: 'c1', ownerId: PERSON.id, strategy: 'helm', status: 'running', ...over });
const deal = (id: string): WorkflowDeal => ({ id, event: 'x' });
const WAITING = { dependency: 'temporal' as const, name: 'Temporal', since: '2026-12-09T10:00:00.000Z', reason: 'it refused the connection (ECONNREFUSED)' };

type OAuthClientsOfRoute = Pick<AppOAuthClients, 'info' | 'list' | 'create' | 'revoke'>;

function setup(withOAuth: boolean | OAuthClientsOfRoute = false) {
  const appService = mock<AppService>();
  const clusterService = mock<Pick<ClusterService, 'getById'>>();
  const appExposureService = mock<AppExposureService>();
  const temporalBridge = mock<TemporalBridge>();
  const toolCalling = mock<Pick<ToolCallParsers, 'change'>>();
  const mockedClients = withOAuth === true ? mock<OAuthClientsOfRoute>() : undefined;
  const appOAuthClients = typeof withOAuth === 'object' ? withOAuth : mockedClients;
  const db = memoryDatabase();
  const router = deploymentsRouter({ appService, clusterService, appExposureService, temporalBridge, toolCalling, db, io: mock<SocketServer>(), appOAuthClients });
  appService.getById.calledWith('d1', PERSON.id).mockResolvedValue(deployment());
  const call = (path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', body?: unknown, user?: HarnessUser): Promise<RouteAnswer> =>
    routesInProcess({ prefix: '/api/deployments', router: () => router, user: PERSON }).then((routes) => routes.request(method, `/api/deployments${path}`, { ...(body !== undefined ? { body } : {}), ...(user ? { user } : {}) }));
  return { appService, clusterService, appExposureService, temporalBridge, toolCalling, appOAuthClients: mockedClients, db, call };
}

describe('listing deployments', () => {
  it('scopes to the caller, saying on each app what the caller may do with it', async () => {
    const { appService, call } = setup();
    appService.getAll.calledWith(PERSON.id).mockResolvedValue([{ ...deployment(), listing: { checked: true, onCluster: true } }, { ...deployment({ id: 'd3', ownerId: 'someone-else' }), listing: { checked: true, onCluster: true } }]);
    expect((await call('')).data).toEqual([
      { ...deployment(), listing: { checked: true, onCluster: true }, volumes: [{ key: 'db', size: '2Gi' }], can: ['run'] },
      { ...deployment({ id: 'd3', ownerId: 'someone-else' }), listing: { checked: true, onCluster: true }, volumes: [{ key: 'db', size: '2Gi' }], can: [] },
    ]);
  });

  it('never rides a sealed field along in a listing or anything else it sends', async () => {
    const { appService, call } = setup();
    const sealed = { nextcloudAdminPassword: 'nc-admin', minioRootPassword: 'minio-root', vllmHfToken: 'hf_x', hermesDashboardPassword: 'hermes-x' };
    appService.getAll.mockResolvedValue([{ ...deployment({ appType: 'nextcloud' }), ...sealed, listing: { checked: true, onCluster: true } }]);
    appService.updateModules.mockResolvedValue({ deployment: { ...deployment(), ...sealed } } as never);
    const listed = await call('');
    const changed = await call('/d1/modules', 'PATCH', { modules: [] });
    expect(listed.data).toMatchObject([{ id: 'd1', appType: 'nextcloud' }]);
    for (const body of [listed.data, changed.data]) for (const value of Object.values(sealed)) expect(JSON.stringify(body)).not.toContain(value);
  });

  it('says on each app the volumes it keeps: an app from a spec, the spec\'s own at their sizes; any other, the ones its construct names', async () => {
    const { appService, db, call } = setup();
    await db.infrastructure.saveAppSpec({ id: 'jellyfin', spec: JELLYFIN_SPEC, builtIn: true, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' });
    appService.getAll.mockResolvedValue([
      { ...deployment({ id: 'd4', appType: 'jellyfin', strategy: 'native', storage: { '/media': '20Gi' } }), listing: { checked: true, onCluster: true } },
      { ...deployment({ appType: 'wordpress', storage: { db: '8Gi' } }), listing: { checked: true, onCluster: true } },
    ]);
    const listed = (await call('')).data as { id: string; volumes: unknown }[];
    expect(listed.find((app) => app.id === 'd4')?.volumes).toEqual([{ key: '/config', size: '2Gi' }, { key: '/cache', size: '2Gi' }, { key: '/media', size: '20Gi' }]);
    expect(listed.find((app) => app.id === 'd1')?.volumes).toEqual([{ key: 'db', size: '8Gi' }, { key: 'web' }]);
  });

  it('says each volume at the size its machine holds when the machine was read, over what the record says', async () => {
    const { appService, call } = setup();
    appService.getAll.mockResolvedValue([{ ...deployment({ storage: { db: '10Gi' } }), listing: { checked: true, onCluster: true }, held: new Map([['odoo-pg-pvc', { size: '30Gi', storageClass: 'local-path' }]]) }]);
    const [listed] = (await call('')).data as { volumes: unknown }[];
    expect(listed?.volumes).toEqual([{ key: 'db', size: '30Gi' }]);
    expect(listed).not.toHaveProperty('held');
  });

  it('says the size a running resize is growing a volume to, and no longer once the resize ended', async () => {
    const { appService, call } = setup();
    const growing = { workflowId: 'app-d1-2', action: 'app-resize' as const, newStorage: { db: '12Gi' } };
    appService.getAll.mockResolvedValue([
      { ...deployment({ storage: { db: '8Gi' }, status: 'deploying', temporalWorkflowId: 'app-d1-2', followedFor: growing }), listing: { checked: true, onCluster: true } },
      { ...deployment({ id: 'd2', storage: { db: '8Gi' }, status: 'running', temporalWorkflowId: 'app-d1-2', followedFor: growing }), listing: { checked: true, onCluster: true } },
    ]);
    const listed = (await call('')).data as { id: string; volumes: unknown }[];
    expect(listed.find((app) => app.id === 'd1')?.volumes).toEqual([{ key: 'db', size: '8Gi', growingTo: '12Gi' }]);
    expect(listed.find((app) => app.id === 'd2')?.volumes).toEqual([{ key: 'db', size: '8Gi' }]);
  });

  it('lists what is deployable, built-ins and the person\'s own', async () => {
    const { db, call } = setup();
    await db.infrastructure.saveAppSpec({ id: 'mine', name: 'mine', ownerId: PERSON.id, spec: { image: 'x' } } as never);
    await db.infrastructure.saveAppSpec({ id: 'theirs', name: 'theirs', ownerId: 'someone-else', spec: { image: 'y' } } as never);
    const ids = ((await call('/catalogue')).data as { id: string; deploysFromSpec: boolean }[]);
    expect(ids.map((spec) => spec.id)).toContain('mine');
    expect(ids.map((spec) => spec.id)).not.toContain('theirs');
    expect(ids.find((spec) => spec.id === 'mine')?.deploysFromSpec).toBe(true);
  });
});

describe('deploying', () => {
  const asked = { name: 'shop', clusterId: 'c1', appType: 'nextcloud' };

  it('starts the deploy on a cluster the person may deploy to and answers 202 with its workflow', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.calledWith('c1', matches<Principal>((who) => who.id === PERSON.id), 'deploy-to').mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.calledWith(matches<Record<string, unknown>>((request) => request.name === 'shop'), PERSON.id).mockResolvedValue({ id: 'w1', resourceId: 'd9', event: 'app-deploy' });
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(202);
    expect(answer.data).toEqual({ message: 'Deployment started', deploymentName: 'shop', id: 'd9', workflowId: 'w1', state: 'running' });
  });

  it('refuses a request that names a project\'s app, in the words of the one deploy every asker goes through', async () => {
    const { clusterService, call, temporalBridge } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.calledWith(matches<Record<string, unknown>>((request) => request.appType === 'gitapp'), PERSON.id).mockRejectedValue(new DeployRequestProblem('a gitapp app is made by Koala from its project, never deployed by hand'));
    const answer = await call('', 'POST', { ...asked, appType: 'gitapp' });
    expect(answer).toMatchObject({ status: 400, data: { error: 'a gitapp app is made by Koala from its project, never deployed by hand' } });
  });

  it('says the cluster is not found when the person may not deploy to it', async () => {
    const { call } = setup();
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(404);
    expect(answer.data).toEqual({ error: 'Cluster not found' });
  });

  it('answers 400 with the reason when the cluster cannot fit the app', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.mockRejectedValue(new CapacityError('vLLM needs about 6 GiB of RAM but this cluster has 2 GiB'));
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(400);
    expect(answer.data).toEqual({ error: 'vLLM needs about 6 GiB of RAM but this cluster has 2 GiB' });
  });

  it('answers 400 with the reason when the request itself is refused', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.mockRejectedValue(new DeployRequestProblem('a model server takes no pgTag: its GPUs, vendor, Hugging Face token and image each have their own field'));
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(400);
    expect(answer.data).toEqual({ error: 'a model server takes no pgTag: its GPUs, vendor, Hugging Face token and image each have their own field' });
  });

  it('answers 503 with Temporal\'s state only when Temporal is not answering', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.mockRejectedValue(new DependencyDownError('temporal', '2026-11-13T10:02:00Z', 'it refused the connection (ECONNREFUSED)'));
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(503);
    expect(answer.data).toMatchObject({ dependency: 'temporal', reason: 'it refused the connection (ECONNREFUSED)' });
  });

  it('answers a saved credential it can no longer read with 409 and what to do, never as Temporal being down', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.mockRejectedValue(new UnreadableCredential('huggingface', 'hfToken'));
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(409);
    expect(answer.data).toEqual({ error: 'your huggingface hfToken was saved under a key this Koala no longer holds; enter it again under Cloud providers' });
  });

  it('answers a failure it did not expect with 500 and its reason, never as Temporal being down', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.deployApp.mockRejectedValue(new Error('the deployment record could not be saved'));
    const answer = await call('', 'POST', asked);
    expect(answer.status).toBe(500);
    expect(answer.data).toEqual({ error: 'the deployment record could not be saved', errorId: expect.any(String) as string });
  });
});

describe('planning a deploy', () => {
  const asked = { name: 'qwen', clusterId: 'c1', appType: 'vllm', vllmGpuCount: 1, vllmModel: 'org/model' };
  const fit = { fits: true as const, maxContext: 101376, reason: '99k tokens of context fit' };

  it('answers the plan for a cluster the person may deploy to, as that person', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.calledWith('c1', matches<Principal>((who) => who.id === PERSON.id), 'deploy-to').mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.planDeploy.calledWith(matches<Record<string, unknown>>((request) => request.vllmModel === 'org/model'), PERSON.id).mockResolvedValue({ context: fit });
    const answer = await call('/plan', 'POST', asked);
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual({ context: fit });
  });

  it('plans nothing for a request the one deploy check refuses, saying its words', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.planDeploy.calledWith(matches<Record<string, unknown>>((request) => request.appType === 'gitapp'), PERSON.id).mockRejectedValue(new DeployRequestProblem('a gitapp app is made by Koala from its project, never deployed by hand'));
    expect(await call('/plan', 'POST', { ...asked, appType: 'gitapp' })).toMatchObject({ status: 400, data: { error: 'a gitapp app is made by Koala from its project, never deployed by hand' } });
  });

  it('plans nothing on a cluster the person may not deploy to', async () => {
    const { temporalBridge, call } = setup();
    expect(await call('/plan', 'POST', asked)).toMatchObject({ status: 404, data: { error: 'Cluster not found' } });
    expect(temporalBridge.planDeploy).not.toHaveBeenCalled();
  });

  it('answers 503 with Hugging Face\'s state when it is not answering, never a guessed plan', async () => {
    const { clusterService, temporalBridge, call } = setup();
    clusterService.getById.mockResolvedValue({ id: 'c1' } as ClusterMetadata);
    temporalBridge.planDeploy.mockRejectedValue(new DependencyDownError('huggingface', '2026-12-15T12:00:00Z', 'it refused the connection (ECONNREFUSED)'));
    const answer = await call('/plan', 'POST', asked);
    expect(answer.status).toBe(503);
    expect(answer.data).toMatchObject({ dependency: 'huggingface', reason: 'it refused the connection (ECONNREFUSED)' });
  });
});

describe('destroying', () => {
  it('starts the destroy workflow and answers 202', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.destroyApp.calledWith('d1').mockResolvedValue(deal('w2'));
    const answer = await call('/d1', 'DELETE');
    expect(answer.status).toBe(202);
    expect(answer.data).toEqual({ message: 'Destroying app', deploymentId: 'd1', workflowId: 'w2', state: 'running' });
  });

  it('removes a MinIO app someone already runs the way any app is removed, though Koala no longer deploys MinIO', async () => {
    const { appService, temporalBridge, call } = setup();
    appService.getById.calledWith('d1', PERSON.id).mockResolvedValue(deployment({ appType: 'minio', name: 'files' }));
    temporalBridge.destroyApp.calledWith('d1').mockResolvedValue(deal('w9'));
    expect(await call('/d1', 'DELETE')).toMatchObject({ status: 202, data: { message: 'Destroying app', deploymentId: 'd1', workflowId: 'w9', state: 'running' } });
  });

  it('passes removeModel to destroyApp only when explicitly requested in body or query', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.destroyApp.mockResolvedValueOnce(deal('w-rm'));
    expect((await call('/d1', 'DELETE', { removeModel: true })).status).toBe(202);
    expect(temporalBridge.destroyApp).toHaveBeenCalledWith('d1', { removeModel: true });

    temporalBridge.destroyApp.mockClear();
    temporalBridge.destroyApp.mockResolvedValueOnce(deal('w-rm-q'));
    expect((await call('/d1?removeModel=true', 'DELETE')).status).toBe(202);
    expect(temporalBridge.destroyApp).toHaveBeenCalledWith('d1', { removeModel: true });

    temporalBridge.destroyApp.mockClear();
    temporalBridge.destroyApp.calledWith('d1').mockResolvedValue(deal('w-keep'));
    expect((await call('/d1', 'DELETE', { removeModel: false })).status).toBe(202);
    expect(temporalBridge.destroyApp).toHaveBeenCalledWith('d1');
  });

  it('destroys an app still deploying the way any app is destroyed', async () => {
    const { appService, temporalBridge, call } = setup();
    appService.getById.mockResolvedValue(deployment({ status: 'deploying' }));
    temporalBridge.destroyApp.calledWith('d1').mockResolvedValue(deal('w3'));
    const answer = await call('/d1', 'DELETE');
    expect(answer.status).toBe(202);
    expect(answer.data).toEqual({ message: 'Destroying app', deploymentId: 'd1', workflowId: 'w3', state: 'running' });
  });

  it('says the deployment is not found when it is not the person\'s', async () => {
    const { call } = setup();
    expect((await call('/elsewhere', 'DELETE')).status).toBe(404);
  });

  it('keeps the app and says why when its destroy cannot be started', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.destroyApp.mockRejectedValue(new DependencyDownError('temporal', '2026-11-17T10:00:00Z', 'it refused the connection (ECONNREFUSED)'));
    const answer = await call('/d1', 'DELETE');
    expect(answer.status).toBe(503);
    expect((answer.data as { error: string }).error).toContain('Temporal isn\'t answering');
    temporalBridge.destroyApp.mockRejectedValue(new AppStackUnknown('shop was deployed before Koala recorded which Terraform state is its, so it cannot be destroyed, resized or changed through Koala'));
    const refused = await call('/d1', 'DELETE');
    expect(refused.status).toBe(409);
    expect((refused.data as { error: string }).error).toContain('cannot be destroyed, resized or changed through Koala');
  });
});

describe('an app\'s details', () => {
  it('shows its sign-in to its owner on asking, never cached, and a stranger\'s as missing', async () => {
    const { appService, call } = setup();
    appService.signIns.calledWith('d1', PERSON.id).mockResolvedValue([{ describe: 'The Hermes dashboard', login: 'admin', password: 'generated' }] as never);
    const answer = await call('/d1/sign-in');
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.data).toEqual({ signIns: [{ describe: 'The Hermes dashboard', login: 'admin', password: 'generated' }] });
    expect((await call('/elsewhere/sign-in')).status).toBe(404);
  });

  it('reads helm status and diagnostics as the person asking, answering 500 with the reason when the cluster cannot be reached', async () => {
    const { appService, call } = setup();
    appService.getHelmStatus.calledWith('d1', PERSON.id).mockResolvedValue('deployed');
    appService.getDiagnostics.calledWith('d1', PERSON.id).mockResolvedValue('all good');
    expect((await call('/d1/helm')).data).toEqual({ content: 'deployed' });
    expect((await call('/d1/diagnostics')).data).toEqual({ content: 'all good' });
    appService.getHelmStatus.mockRejectedValue(new Error('cluster unreachable'));
    const down = await call('/d1/helm');
    expect(down.status).toBe(500);
    expect(down.data).toEqual({ error: 'cluster unreachable', errorId: expect.any(String) as string });
  });

  it('lists the app\'s pods, and says so when they cannot be listed', async () => {
    const { appService, call } = setup();
    appService.listPods.mockResolvedValueOnce([{ metadata: { name: 'p1' } }] as never);
    expect((await call('/d1/pods')).data).toEqual([{ metadata: { name: 'p1' } }]);
    appService.listPods.mockRejectedValueOnce(new Error('kubectl timeout'));
    const failed = await call('/d1/pods');
    expect(failed.status).toBe(500);
    expect(failed.data).toEqual({ error: 'Failed to list pods' });
  });
});

describe('exposing an app', () => {
  it('exposes it publicly by default and locally when asked', async () => {
    const { appExposureService, call } = setup();
    appExposureService.exposePublic.calledWith('d1').mockResolvedValue({ url: 'https://x' } as never);
    appExposureService.exposeLocal.calledWith('d1').mockResolvedValue({ url: 'http://local' } as never);
    expect((await call('/d1/expose', 'POST', {})).data).toEqual({ url: 'https://x' });
    expect((await call('/d1/expose', 'POST', { mode: 'local' })).data).toEqual({ url: 'http://local' });
  });

  it('says a game server has no web interface to expose', async () => {
    const { appService, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'palworld' }));
    const answer = await call('/d1/expose', 'POST', {});
    expect(answer.status).toBe(400);
    expect((answer.data as { error: string }).error).toMatch(/"palworld" has no HTTP interface to expose/);
  });

  it('says the deployment is not found, or why exposing failed', async () => {
    const { appExposureService, call } = setup();
    expect((await call('/elsewhere/expose', 'POST', {})).status).toBe(404);
    appExposureService.exposePublic.mockRejectedValue(new Error('no tunnel'));
    const failed = await call('/d1/expose', 'POST', {});
    expect(failed.status).toBe(500);
    expect(failed.data).toEqual({ error: 'no tunnel' });
  });

  it('stops exposing it publicly or locally', async () => {
    const { appExposureService, call } = setup();
    appExposureService.unexposePublic.mockResolvedValue({ ok: true } as never);
    appExposureService.unexposeLocal.mockResolvedValue({ local: true } as never);
    expect((await call('/d1/unexpose', 'POST', {})).data).toEqual({ ok: true });
    expect((await call('/d1/unexpose', 'POST', { mode: 'local' })).data).toEqual({ local: true });
    expect((await call('/elsewhere/unexpose', 'POST', {})).status).toBe(404);
    appExposureService.unexposePublic.mockRejectedValue(new Error('gone'));
    expect((await call('/d1/unexpose', 'POST', {})).status).toBe(500);
  });

  it('changes the path an app is exposed at, only to text', async () => {
    const { appExposureService, call } = setup();
    appExposureService.updateExposurePath.calledWith('d1', '/admin').mockResolvedValue({ path: '/admin' } as never);
    expect((await call('/d1/exposure-path', 'PATCH', { path: '/admin' })).data).toEqual({ path: '/admin' });
    expect((await call('/d1/exposure-path', 'PATCH', { path: 5 })).status).toBe(400);
    expect((await call('/elsewhere/exposure-path', 'PATCH', { path: '/x' })).status).toBe(404);
    appExposureService.updateExposurePath.mockRejectedValue(new Error('bad path'));
    expect((await call('/d1/exposure-path', 'PATCH', { path: '/y' })).status).toBe(500);
  });
});

describe('changing a deployment', () => {
  it('sets the modules of an app, answering 202, only from a list of names', async () => {
    const { appService, call } = setup();
    appService.updateModules.mockResolvedValue({ ok: true } as never);
    const answer = await call('/d1/modules', 'PATCH', { modules: ['sale', 'crm'] });
    expect(answer.status).toBe(202);
    expect(appService.updateModules).toHaveBeenCalledWith('d1', ['sale', 'crm'], PERSON.id, expect.anything());
    expect((await call('/d1/modules', 'PATCH', { modules: [1] })).status).toBe(400);
  });

  it.each(['../../secrets', '..', '/etc', 'a/b', 'a\\b', "x', 'data': ['", '', '.hidden'])('refuses the module name %j, naming it, and changes nothing', async (name) => {
    const { appService, call } = setup();
    const answer = await call('/d1/modules', 'PATCH', { modules: ['sale', name] });
    expect(answer.status).toBe(400);
    expect((answer.data as { error: string }).error).toContain(`${JSON.stringify(name)} is not a module name`);
    expect(appService.updateModules).not.toHaveBeenCalled();
  });

  it('resizes disks from sizes given as text', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.resizeDisk.calledWith('d1', matches<Record<string, string>>((storage) => storage.db === '20Gi')).mockResolvedValue(deal('w3'));
    const answer = await call('/d1/storage', 'PATCH', { storage: { db: '20Gi' } });
    expect(answer.status).toBe(202);
    expect(answer.data).toEqual({ message: 'Resize started', deploymentId: 'd1', workflowId: 'w3', state: 'running' });
    expect((await call('/d1/storage', 'PATCH', { storage: 5 })).status).toBe(400);
    expect((await call('/elsewhere/storage', 'PATCH', { storage: { db: '1Gi' } })).status).toBe(404);
    temporalBridge.resizeDisk.mockRejectedValue(new AppBusy('shop', 'app-deploy'));
    expect(await call('/d1/storage', 'PATCH', { storage: { db: '2Gi' } })).toMatchObject({ status: 409, data: { error: 'shop is already being deployed; wait for it or stop it' } });
    temporalBridge.resizeDisk.mockResolvedValue({ ...deal('app-d1-4'), waiting: WAITING });
    expect(await call('/d1/storage', 'PATCH', { storage: { db: '2Gi' } })).toMatchObject({ status: 202, data: { state: 'waiting', waiting: WAITING } });
  });

  it('refuses, with why, a resize of an app deployed from its spec that would shrink a volume or names one it does not keep, and starts nothing', async () => {
    const { appService, db, temporalBridge, call } = setup();
    await db.infrastructure.saveAppSpec({ id: 'jellyfin', spec: JELLYFIN_SPEC, builtIn: true, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' });
    appService.getById.mockResolvedValue(deployment({ name: 'films', appType: 'jellyfin', strategy: 'native', storage: { '/media': '20Gi' } }));
    expect(await call('/d1/storage', 'PATCH', { storage: { '/media': '15Gi' } })).toMatchObject({ status: 400, data: { error: '/media of films holds 20Gi, and a volume can only grow: give 20Gi or more' } });
    expect(await call('/d1/storage', 'PATCH', { storage: { media: '50Gi' } })).toMatchObject({ status: 400, data: { error: 'films keeps no volume media; its volumes are /config, /cache, /media' } });
    expect(await call('/d1/config', 'PATCH', { storage: { '/config': '1Gi' } })).toMatchObject({ status: 400, data: { error: '/config of films holds 2Gi, and a volume can only grow: give 2Gi or more' } });
    expect(temporalBridge.resizeDisk).not.toHaveBeenCalled();
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
    temporalBridge.resizeDisk.mockResolvedValue(deal('w7'));
    expect((await call('/d1/storage', 'PATCH', { storage: { '/media': '50Gi' } })).status).toBe(202);
    expect(temporalBridge.resizeDisk).toHaveBeenCalledWith('d1', { '/media': '50Gi' });
  });

  it('judges a resize against what the machine holds: a record that says more is not in the way of growing the disk, and one that says less lets no shrink through', async () => {
    const { appService, temporalBridge, call } = setup();
    temporalBridge.resizeDisk.mockResolvedValue(deal('w8'));
    appService.getById.mockResolvedValue(deployment({ name: 'shop', storage: { db: '50Gi' } }));
    appService.disksOf.mockResolvedValue(new Map([['odoo-pg-pvc', { size: '2Gi', storageClass: 'longhorn' }]]));
    expect((await call('/d1/storage', 'PATCH', { storage: { db: '10Gi' } })).status).toBe(202);
    appService.getById.mockResolvedValue(deployment({ name: 'shop', storage: { db: '2Gi' } }));
    appService.disksOf.mockResolvedValue(new Map([['odoo-pg-pvc', { size: '30Gi', storageClass: 'longhorn' }]]));
    expect(await call('/d1/storage', 'PATCH', { storage: { db: '10Gi' } })).toMatchObject({ status: 400, data: { error: 'db of shop holds 30Gi, and a volume can only grow: give 30Gi or more' } });
  });

  it('takes a resize for a machine that cannot be read now, leaving its size to the resize itself, which reads the machine before it changes anything', async () => {
    const { appService, temporalBridge, call } = setup();
    temporalBridge.resizeDisk.mockResolvedValue({ ...deal('w9'), waiting: WAITING });
    appService.getById.mockResolvedValue(deployment({ name: 'shop', storage: { db: '50Gi' } }));
    appService.disksOf.mockRejectedValue(new Error('desk is stopped until something runs on it'));
    expect((await call('/d1/storage', 'PATCH', { storage: { db: '10Gi' } })).status).toBe(202);
    expect((await call('/d1/storage', 'PATCH', { storage: { web: '10Gi' } })).status).toBe(400);
    expect((await call('/d1/storage', 'PATCH', { storage: { db: 'lots' } })).status).toBe(400);
  });

  it('syncs a config change, merging settings the app\'s schema accepts', async () => {
    const { appService, temporalBridge, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'palworld' }));
    temporalBridge.updateConfigAndSync.mockResolvedValue(deal('w4'));
    const answer = await call('/d1/config', 'PATCH', { vllmGpuCount: 2 });
    expect(answer.status).toBe(202);
    expect(answer.data).toEqual({ message: 'Config updated, sync started', deploymentId: 'd1', workflowId: 'w4', state: 'running' });
  });

  it('refuses a config change to a MinIO app someone already runs, since Koala no longer deploys MinIO, and syncs nothing', async () => {
    const { appService, temporalBridge, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'minio' }));
    const answer = await call('/d1/config', 'PATCH', { webTag: 'RELEASE.2026-06-01T00-00-00Z' });
    expect(answer).toMatchObject({ status: 400, data: { error: 'MinIO is no longer an app Koala deploys: a MinIO app you already run can still be removed, and Koala keeps your files in its own store' } });
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
  });

  it('refuses an image for Odoo, which runs the build Koala pins, saying so, and syncs nothing', async () => {
    const { appService, temporalBridge, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'odoo' }));
    const answer = await call('/d1/config', 'PATCH', { webRepo: 'someone/odoo', webTag: '17.0' });
    expect(answer.status).toBe(400);
    expect(answer.data).toEqual({ error: 'Odoo runs the build Koala pins, with its sign-in through Koala; Odoo with modules of your own is an Odoo project, so it takes no webRepo' });
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
  });

  it('decides a change to a model server\'s GPUs against what its machine reports, as a deploy is, and syncs only what it allows', async () => {
    const { appService, clusterService, temporalBridge, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'vllm', vllmGpuCount: 1, vllmModel: 'Qwen/Qwen3-8B', clusterId: 'machine-desk' }));
    clusterService.getById.mockResolvedValue({ id: 'machine-desk', name: 'desk', machineId: 'desk', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }] } as never);
    temporalBridge.updateConfigAndSync.mockResolvedValue(deal('w5'));
    expect((await call('/d1/config', 'PATCH', { vllmGpuCount: 4 })).data).toEqual({ error: 'This app asks for 4 NVIDIA GPUs, and desk has 2 NVIDIA GPUs. Ask for 2 or fewer.' });
    expect((await call('/d1/config', 'PATCH', { vllmGpuCount: 0 })).data).toEqual({ error: 'Say how many GPUs vLLM uses: 1 or more. Koala runs no model on CPU.' });
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
    expect((await call('/d1/config', 'PATCH', { vllmGpuCount: 2 })).status).toBe(202);
    expect(temporalBridge.updateConfigAndSync).toHaveBeenCalledWith('d1', { vllmGpuCount: 2, vllmGpuVendor: 'nvidia', gpuResource: 'nvidia.com/gpu' });
  });

  it('gives Immich the GPU its owner picks in its settings, refuses one the machine cannot give with why, and gives it back when they pick the CPU', async () => {
    const { appService, clusterService, temporalBridge, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'immich', immichGpu: 'none', clusterId: 'machine-desk' }));
    clusterService.getById.mockResolvedValue({ id: 'machine-desk', name: 'desk', machineId: 'desk', gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 1, runtime: true }] } as never);
    temporalBridge.updateConfigAndSync.mockResolvedValue(deal('w5'));
    expect(await call('/d1/config', 'PATCH', { immichGpu: 'amd' })).toMatchObject({ status: 400, data: { error: 'This app asks for 1 AMD GPU, and desk has no AMD GPU (it has 1 × RTX 3090). Pick another machine that has one.' } });
    expect((await call('/d1/config', 'PATCH', { immichGpu: 'cuda' })).status).toBe(400);
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
    expect((await call('/d1/config', 'PATCH', { immichGpu: 'nvidia' })).status).toBe(202);
    expect(temporalBridge.updateConfigAndSync).toHaveBeenLastCalledWith('d1', { immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' });
    appService.getById.mockResolvedValue(deployment({ appType: 'immich', immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu', clusterId: 'machine-desk' }));
    expect((await call('/d1/config', 'PATCH', { immichGpu: 'none' })).status).toBe(202);
    expect(temporalBridge.updateConfigAndSync).toHaveBeenLastCalledWith('d1', { immichGpu: 'none', gpuResource: '' });
  });

  it('decides a change to vLLM\'s tool calling by the rules a deploy follows, as the app\'s owner, refusing with why', async () => {
    const { appService, temporalBridge, toolCalling, call } = setup();
    const app = deployment({ appType: 'vllm', vllmGpuCount: 1, vllmModel: 'Qwen/Qwen3-8B', gpuResource: 'nvidia.com/gpu' });
    appService.getById.mockResolvedValue(app);
    temporalBridge.updateConfigAndSync.mockResolvedValue(deal('w6'));
    toolCalling.change.calledWith(app, matches((patch: Record<string, unknown>) => patch.vllmToolCallParser === 'made-up'), matches((asking: { ownerId?: string }) => asking.ownerId === PERSON.id)).mockResolvedValue({ problem: 'made-up is not a tool call parser Koala knows' });
    toolCalling.change.calledWith(app, matches((patch: Record<string, unknown>) => patch.vllmModel === 'someone/their-own-model'), matches(() => true)).mockResolvedValue({ problem: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' });
    toolCalling.change.calledWith(app, matches((patch: Record<string, unknown>) => patch.vllmToolCallParser === ''), matches(() => true)).mockResolvedValue({ vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' });
    toolCalling.change.calledWith(app, matches((patch: Record<string, unknown>) => patch.vllmToolCallingEnabled === false), matches(() => true)).mockResolvedValue({ vllmToolCallingEnabled: false });
    expect(await call('/d1/config', 'PATCH', { vllmToolCallingEnabled: true, vllmToolCallParser: 'made-up' })).toMatchObject({ status: 400, data: { error: 'made-up is not a tool call parser Koala knows' } });
    expect((await call('/d1/config', 'PATCH', { vllmModel: 'someone/their-own-model', vllmToolCallingEnabled: true })).data).toEqual({ error: 'someone/their-own-model\'s chat template has no tool call format Koala knows: pick a parser, or turn tool calling off' });
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
    expect((await call('/d1/config', 'PATCH', { vllmToolCallingEnabled: true, vllmToolCallParser: '' })).status).toBe(202);
    expect(temporalBridge.updateConfigAndSync).toHaveBeenLastCalledWith('d1', { vllmToolCallingEnabled: true, vllmToolCallParser: 'hermes' });
    expect((await call('/d1/config', 'PATCH', { vllmToolCallingEnabled: false })).status).toBe(202);
    expect(temporalBridge.updateConfigAndSync).toHaveBeenLastCalledWith('d1', { vllmToolCallingEnabled: false });
  });

  it('answers 502 with why when the model\'s chat template cannot be read, never as Temporal being down', async () => {
    const { appService, temporalBridge, toolCalling, call } = setup();
    appService.getById.mockResolvedValue(deployment({ appType: 'vllm', vllmGpuCount: 1, vllmModel: 'Qwen/Qwen3-8B', gpuResource: 'nvidia.com/gpu' }));
    toolCalling.change.mockRejectedValue(new ChatTemplateUnread('Hugging Face did not answer for Qwen/Qwen3-8B\'s chat template: it answered 503'));
    expect(await call('/d1/config', 'PATCH', { vllmModel: 'Qwen/Qwen3-8B' })).toMatchObject({ status: 502, data: { error: 'Hugging Face did not answer for Qwen/Qwen3-8B\'s chat template: it answered 503' } });
    expect(temporalBridge.updateConfigAndSync).not.toHaveBeenCalled();
  });

  it('refuses a config that is not one, settings for an app without a schema, and settings the schema rejects', async () => {
    const { appService, call } = setup();
    expect((await call('/d1/config', 'PATCH', { vllmGpuCount: 'many' })).status).toBe(400);
    expect((await call('/d1/config', 'PATCH', { appSettings: { a: 1 } })).data).toEqual({ error: 'App type "odoo" has no settings schema' });
    appService.getById.calledWith('d1', PERSON.id).mockResolvedValue(deployment({ appType: 'palworld' }));
    const invalid = await call('/d1/config', 'PATCH', { appSettings: { serverName: 12345, maxPlayers: 'many' } });
    expect(invalid.status).toBe(400);
    expect(invalid.data).toMatchObject({ error: 'Invalid settings' });
    expect((await call('/elsewhere/config', 'PATCH', { vllmGpuCount: 1 })).status).toBe(404);
  });

  it('answers a change that waits on Temporal with its state, a change refused for good with why, and one while another job runs with 409', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.updateConfigAndSync.mockResolvedValue({ ...deal('app-d1-4'), waiting: WAITING });
    expect(await call('/d1/config', 'PATCH', { vllmGpuCount: 2 })).toMatchObject({ status: 202, data: { state: 'waiting', waiting: WAITING, message: 'Config updated; the sync starts when Temporal answers' } });
    temporalBridge.updateConfigAndSync.mockRejectedValue(new AppJobRefused('the settings change could not be started: namespace gone'));
    expect(await call('/d1/config', 'PATCH', { vllmGpuCount: 2 })).toMatchObject({ status: 502, data: { error: 'the settings change could not be started: namespace gone' } });
    temporalBridge.updateConfigAndSync.mockRejectedValue(new AppBusy('shop', 'app-resize'));
    expect((await call('/d1/config', 'PATCH', { vllmGpuCount: 2 })).status).toBe(409);
  });

  it('changes an app\'s modules or exposure only for whoever may run its jobs, even when they may see it', async () => {
    const { appService, appExposureService, call } = setup();
    appService.getById.calledWith('d2', PERSON.id).mockResolvedValue(deployment({ id: 'd2', ownerId: 'someone-else' }));
    const refused = { status: 403, data: { error: 'Only the owner can deploy, resize, change or remove this app.' } };
    expect(await call('/d2/modules', 'PATCH', { modules: ['sale'] })).toMatchObject(refused);
    expect(await call('/d2/expose', 'POST', { mode: 'public' })).toMatchObject(refused);
    expect(await call('/d2/unexpose', 'POST', { mode: 'public' })).toMatchObject(refused);
    expect(await call('/d2/exposure-path', 'PATCH', { path: '/shop' })).toMatchObject(refused);
    expect(appService.updateModules).not.toHaveBeenCalled();
    expect(appExposureService.exposePublic).not.toHaveBeenCalled();
    expect(appExposureService.unexposePublic).not.toHaveBeenCalled();
    expect(appExposureService.updateExposurePath).not.toHaveBeenCalled();
  });

  it('asks again or withdraws only for whoever may run the app\'s jobs, even when they may see it', async () => {
    const { appService, temporalBridge, call } = setup();
    appService.getById.calledWith('d2', PERSON.id).mockResolvedValue(deployment({ id: 'd2', ownerId: 'someone-else' }));
    expect(await call('/d2/ask', 'POST')).toMatchObject({ status: 403, data: { error: 'Only the owner can deploy, resize, change or remove this app.' } });
    expect(await call('/d2/ask', 'DELETE')).toMatchObject({ status: 403, data: { error: 'Only the owner can deploy, resize, change or remove this app.' } });
    expect(temporalBridge.askAgain).not.toHaveBeenCalled();
    expect(temporalBridge.withdrawAsk).not.toHaveBeenCalled();
  });

  it('asks again for a job Temporal refused, answering as any ask does', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.askAgain.mockResolvedValue(deal('app-d1-4'));
    expect(await call('/d1/ask', 'POST')).toMatchObject({ status: 202, data: { workflowId: 'app-d1-4', state: 'running' } });
    temporalBridge.askAgain.mockRejectedValue(new AppJobRefused('the deploy could not be started: namespace gone'));
    expect((await call('/d1/ask', 'POST')).status).toBe(502);
    expect((await call('/elsewhere/ask', 'POST')).status).toBe(404);
  });

  it('sets an app\'s own sign-in up again for whoever may run it, saying why when it cannot', async () => {
    const { appService, appExposureService, call } = setup();
    appExposureService.signInAgain.mockResolvedValue(deployment({ signInStatus: 'running', signInReason: '' }));
    expect(await call('/d1/sign-in/again', 'POST')).toMatchObject({ status: 202, data: { signInStatus: 'running' } });
    expect(appExposureService.signInAgain).toHaveBeenCalledWith('d1');
    appExposureService.signInAgain.mockRejectedValue(Object.assign(new Error('Koala does not sign anyone in to WordPress itself'), { status: 409 }));
    expect(await call('/d1/sign-in/again', 'POST')).toMatchObject({ status: 409, data: { error: 'Koala does not sign anyone in to WordPress itself' } });
    appService.getById.calledWith('d2', PERSON.id).mockResolvedValue(deployment({ id: 'd2', ownerId: 'someone-else' }));
    expect(await call('/d2/sign-in/again', 'POST')).toMatchObject({ status: 403, data: { error: 'Only the owner can deploy, resize, change or remove this app.' } });
    expect((await call('/elsewhere/sign-in/again', 'POST')).status).toBe(404);
    expect(appExposureService.signInAgain).toHaveBeenCalledTimes(2);
  });

  it('withdraws an ask that has not started, and says when there is none', async () => {
    const { temporalBridge, call } = setup();
    temporalBridge.withdrawAsk.mockResolvedValue('withdrawn');
    expect(await call('/d1/ask', 'DELETE')).toMatchObject({ status: 200, data: { withdrawn: true } });
    temporalBridge.withdrawAsk.mockResolvedValue('nothing-asked');
    expect((await call('/d1/ask', 'DELETE')).status).toBe(409);
    expect((await call('/elsewhere/ask', 'DELETE')).status).toBe(404);
  });
});

describe('a TabbyAPI deployment\'s resource plan', () => {
  const tabby = () => {
    const parts = setup();
    parts.appService.getById.mockResolvedValue(deployment({ appType: 'tabbyapi', tabbyModel: 'org/model', tabbyMaxSeqLen: 32768 }));
    server.use(http.get('https://huggingface.co/api/models/org/model/tree/main', () => HttpResponse.json([{ type: 'file', path: 'model.safetensors', size: 20e9 }])));
    return parts;
  };

  it('says the plan does not apply to any other app', async () => {
    const { call } = setup();
    expect((await call('/d1/resource-plan')).data).toEqual({ applicable: false });
    expect((await call('/elsewhere/resource-plan')).status).toBe(404);
  });

  it('budgets against the memory the cluster\'s machine reported', async () => {
    const { clusterService, call } = tabby();
    clusterService.getById.mockResolvedValue({ id: 'c1', name: 'desk', machineId: 'desk', status: 'stopped', capacity: { cpuCores: 4, ramGb: 4 } });
    const answer = await call('/d1/resource-plan');
    expect(answer.data).toMatchObject({ applicable: true, cpuLimit: '10' });
    expect((answer.data as { refusal?: string }).refusal).toMatch(/allocatable/);
  });

  it('says it did not check the plan against the machine when its machine has not said how much memory it has, and refuses nothing', async () => {
    const { clusterService, call } = tabby();
    clusterService.getById.mockResolvedValue({ id: 'c1', name: 'desk', machineId: 'desk', status: 'stopped' });
    const answer = await call('/d1/resource-plan');
    expect(answer.data).toMatchObject({ applicable: true, unbudgeted: expect.stringMatching(/^desk has not said how much memory it has/) as unknown });
    expect((answer.data as { refusal?: string }).refusal).toBeUndefined();
  });

  it('says what to set, and plans nothing, when the model\'s size cannot be looked up', async () => {
    const { call } = tabby();
    server.use(http.get('https://huggingface.co/api/models/org/model/tree/main', () => new HttpResponse(null, { status: 500 })));
    const plan = (await call('/d1/resource-plan')).data as Record<string, unknown>;
    expect(plan.applicable).toBe(true);
    expect(plan.unsized).toMatch(/^Koala could not read how big org\/model is from Hugging Face \(.*500.*\), so it cannot size the memory it needs\./);
    expect(plan).not.toHaveProperty('memoryLimit');
    expect(plan).not.toHaveProperty('basis');
  });
});

describe('public access toggle and OAuth API clients', () => {
  it('switches an exposed deployment between private and public and rejects invalid values', async () => {
    const { appExposureService, call } = setup();
    appExposureService.setPublicAccess.calledWith('d1', 'public').mockResolvedValue(deployment({ publicAccess: 'public', ssoClientSecret: 'secret-never-shown' }));
    const bad = await call('/d1/public-access', 'PUT', { access: 'everyone' });
    expect(bad.status).toBe(400);
    const ok = await call('/d1/public-access', 'PUT', { access: 'public' });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ id: 'd1', publicAccess: 'public' });
    expect(JSON.stringify(ok.data)).not.toContain('secret-never-shown');
  });

  it('tells the person root\'s own refusal of an OAuth client, with root\'s status', async () => {
    const { appOAuthClients, call } = setup(true);
    appOAuthClients!.create.mockRejectedValue(new AppOAuthClientError(404, 'this server issues no app OAuth clients'));
    appOAuthClients!.list.mockRejectedValue(new AppOAuthClientError(401, 'unknown instance or credential'));
    const created = await call('/d1/oauth-clients', 'POST', { name: 'Zapier' });
    expect([created.status, created.data]).toEqual([404, { error: 'this server issues no app OAuth clients' }]);
    const listed = await call('/d1/oauth-clients');
    expect([listed.status, listed.data]).toEqual([401, { error: 'unknown instance or credential' }]);
    const revoked = await call('/d1/oauth-clients/c-api', 'DELETE');
    expect([revoked.status, revoked.data]).toEqual([401, { error: 'unknown instance or credential' }]);
    expect(appOAuthClients!.revoke).not.toHaveBeenCalled();
  });

  it('answers root not answering with its state, since when and why, for listing, creating and revoking OAuth clients', async () => {
    const rootUrl = 'https://root.oauth-down.test';
    server.use(http.all(`${rootUrl}/*`, () => HttpResponse.error()));
    const states = new DependencyStates({ process: 'backend', described: ['root'], log: () => undefined });
    const clients = new AppOAuthClients({ rootUrl, instanceId: 'inst-1', token: async () => 'instance-token', dependency: states }, { recordClientRevocation: async () => undefined });
    const { call } = setup(clients);
    for (const [path, method, body] of [['/d1/oauth-clients', 'GET', undefined], ['/d1/oauth-clients', 'POST', { name: 'Zapier' }], ['/d1/oauth-clients/c-api', 'DELETE', undefined]] as const) {
      const answer = await call(path, method, body);
      expect(answer.status).toBe(503);
      expect(answer.data).toMatchObject({ dependency: 'root', reason: 'the connection to it failed (fetch failed)' });
      expect((answer.data as { since: string }).since).toMatch(/^\d{4}-\d\d-\d\dT/);
      expect((answer.data as { error: string }).error).toMatch(/^Koala's root isn't answering since \d\d:\d\d UTC: the connection to it failed/);
    }
  });

  it('answers root failing for now with root\'s state, never as root\'s refusal', async () => {
    const rootUrl = 'https://root.oauth-busy.test';
    server.use(http.all(`${rootUrl}/*`, () => HttpResponse.json({ error: 'bad gateway' }, { status: 502 })));
    const states = new DependencyStates({ process: 'backend', described: ['root'], log: () => undefined });
    const clients = new AppOAuthClients({ rootUrl, instanceId: 'inst-1', token: async () => 'instance-token', dependency: states }, { recordClientRevocation: async () => undefined });
    const { call } = setup(clients);
    const answer = await call('/d1/oauth-clients', 'POST', { name: 'Zapier' });
    expect(answer.status).toBe(503);
    expect(answer.data).toMatchObject({ dependency: 'root', reason: 'it answered 502' });
  });

  it('lists, creates, and revokes deployment-scoped app-api OAuth clients and cleans them up on destroy', async () => {
    const { appOAuthClients, temporalBridge, call } = setup(true);
    appOAuthClients!.info.calledWith('d1').mockReturnValue({
      issuer: 'https://root.example.com/oidc',
      tokenEndpoint: 'https://root.example.com/oidc/token',
      resource: 'urn:koala:app:inst-1:d1',
    });
    appOAuthClients!.list.calledWith('d1').mockResolvedValue([
      { clientId: 'c-api', deploymentId: 'd1', kind: 'app-api', name: 'CI', resource: 'urn:koala:app:inst-1:d1', createdAt: '2026-01-01T00:00:00Z' },
      { clientId: 'c-sso', deploymentId: 'd1', kind: 'app-sso', name: 'MinIO SSO', resource: 'urn:koala:app:inst-1:d1', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    appOAuthClients!.create.mockResolvedValue({
      clientId: 'c-new',
      clientSecret: 'one-time-secret',
      deploymentId: 'd1',
      kind: 'app-api',
      name: 'Zapier',
      resource: 'urn:koala:app:inst-1:d1',
      issuer: 'https://root.example.com/oidc',
      tokenEndpoint: 'https://root.example.com/oidc/token',
      createdAt: '2026-01-01T00:00:00Z',
    });
    appOAuthClients!.revoke.mockResolvedValue();
    temporalBridge.destroyApp.calledWith('d1').mockResolvedValue(deal('w-del'));

    const listed = await call('/d1/oauth-clients');
    expect(listed.status).toBe(200);
    expect(listed.data).toMatchObject({
      supported: true,
      tokenEndpoint: 'https://root.example.com/oidc/token',
      resource: 'urn:koala:app:inst-1:d1',
      clients: [{ clientId: 'c-api', name: 'CI' }],
    });

    const created = await call('/d1/oauth-clients', 'POST', { name: 'Zapier' });
    expect(created.status).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.data).toMatchObject({ clientId: 'c-new', clientSecret: 'one-time-secret' });

    const refusedOther = await call('/d1/oauth-clients/c-sso', 'DELETE');
    expect(refusedOther.status).toBe(404);
    const revoked = await call('/d1/oauth-clients/c-api', 'DELETE');
    expect(revoked.status).toBe(200);
    expect(appOAuthClients!.revoke).toHaveBeenCalledWith('c-api');

    const destroyed = await call('/d1', 'DELETE');
    expect(destroyed.status).toBe(202);
    expect(temporalBridge.destroyApp).toHaveBeenCalledWith('d1');
  });
});
