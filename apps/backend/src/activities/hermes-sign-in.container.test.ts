import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waiting, untilFound, KUBE_TOOLS } from '@koala/provision';
import { nodeProcesses, nodeStreams, type DeploymentMetadata } from '../platform/index.js';
import { appServiceType, appStackName, buildAppEnv, ClusterAccess, envSettingsOf, InfrastructureService, StorageAdapter, startedMachine, terraformPlacesFor, type Reach } from '../infrastructure/index.js';
import { resolveHermesDefaults } from '../infrastructure/lib/app-env.js';
import { ClusterProxyService } from '../infrastructure/services/ClusterProxyService.js';
import { InfisicalService } from '../infrastructure/services/InfisicalService.js';
import { GiteaService } from '../projects/services/GiteaService.js';
import { privateCluster } from '../infrastructure/testing/private-cluster.js';
import { mongoTarget } from '../platform/lib/mongo-target.js';
import { testDataDir } from '../platform/testing/data-dir.js';
import type { ClusterSteps } from './cluster-steps.js';
import { applyWatched, untilRolledOut } from './watched-apply.js';
import { DestroyAppActivity } from './DestroyAppActivity.js';
import { applyChartCrds } from './chart-crds.js';
import { MONITORING_CHARTS } from '../monitoring/index.js';

const k3s = await privateCluster(import.meta.filename);
const access = new ClusterAccess({
  here: { koalaMachineId: 'dev1', root: false },
  folder: mkdtempSync(path.join(tmpdir(), 'koala-hermes-sign-in-')),
  processes: nodeProcesses,
  streams: nodeStreams,
  tools: KUBE_TOOLS,
  serviceAccount: k3s.account,
});
const DESK: Reach = startedMachine('machine-desk', k3s.admin);
const steps: ClusterSteps = {
  access,
  infra: new InfrastructureService(terraformPlacesFor({ kind: 'local' }, testDataDir())),
  gitea: new GiteaService('integration-key' as never, { none: 'Hermes is not built in Gitea' }, { dataDir: testDataDir() }),
  infisical: new InfisicalService('integration-key' as never, { none: 'Hermes keeps no secrets in Infisical' }, testDataDir()),
  database: { mongo: mongoTarget(process.env), dataKey: 'integration-key' },
  machineMetricsUrl: { off: 'this test deploys to no other machine' },
  edgeFrom: { off: 'this test deploys to no other machine' },
};
const proxy = new ClusterProxyService(access, async () => false);
const LOG = path.join(mkdtempSync(path.join(tmpdir(), 'koala-hermes-sign-in-log-')), 'hermes.log');
const NAMESPACE = 'hermes-5e6f7a';
const ID = 'hermes-sign-in';
const app = { name: 'hermes', namespace: NAMESPACE, deploymentId: ID, clusterId: DESK.clusterId, clusterName: 'desk', strategy: 'native', appType: 'hermes', logFile: LOG, reach: DESK };

let password: string;
let dashboard: string;

beforeAll(async () => {
  const dep = resolveHermesDefaults({ id: ID, name: app.name, appType: 'hermes', clusterId: app.clusterId, strategy: 'native' } as DeploymentMetadata);
  password = dep.hermesDashboardPassword!;
  const env = buildAppEnv({
    ...envSettingsOf(dep),
    serviceType: appServiceType(false),
    physicalName: app.clusterName,
    strategy: app.strategy,
    namespace: NAMESPACE,
    deploymentId: ID,
    kubeconfigPath: await access.kubeconfigOf(DESK),
    appType: 'hermes',
    storageEnv: StorageAdapter.getStorageEnv('hermes', 'native', {}),
  });
  await applyChartCrds(access, DESK, MONITORING_CHARTS.stack, MONITORING_CHARTS.repo);
  const watched = { what: 'Hermes', reach: DESK, namespaces: [NAMESPACE] };
  await applyWatched(steps, appStackName(app.clusterName, ID), { logFile: LOG, env }, watched);
  await untilRolledOut(steps, watched);
  dashboard = (await proxy.ensurePortForward(DESK, 'hermes', { service: 'hermes', namespace: NAMESPACE, remotePort: 9119 })).replace(/\/$/, '');
  await untilFound('the Hermes dashboard answering through the port-forward', async () => {
    const answer = await fetch(`${dashboard}/api/auth/providers`);
    return answer.status === 200 ? true : waiting(`the dashboard answered ${answer.status}`);
  });
});

afterAll(async () => {
  proxy.stopForCluster(DESK.clusterId);
  try {
    await DestroyAppActivity(app, steps);
  } finally {
    await k3s.stop();
  }
});

const login = async (provider: string, secret: string): Promise<Response> => fetch(`${dashboard}/auth/password-login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ provider, username: 'admin', password: secret }),
});

describe('a Hermes deployed with Terraform through Koala\'s own construct, on a real k3s', () => {
  it('holds no password in its Deployment, only the Secret to read it from', async () => {
    const spec = await access.kubectl(DESK, ['get', 'deployment', 'hermes', '-n', NAMESPACE, '-o', 'json']);
    expect(spec).not.toContain(password);
    const env = (JSON.parse(spec) as { spec: { template: { spec: { containers: { env: { name: string; value?: string; valueFrom?: { secretKeyRef?: { name: string; key: string } } }[] }[] } } } })
      .spec.template.spec.containers[0]!.env.find((entry) => entry.name === 'HERMES_DASHBOARD_BASIC_AUTH_PASSWORD');
    expect(env).toEqual({ name: 'HERMES_DASHBOARD_BASIC_AUTH_PASSWORD', valueFrom: { secretKeyRef: { name: 'hermes-secrets', key: 'HERMES_DASHBOARD_BASIC_AUTH_PASSWORD', optional: false } } });
  });

  it('opens its dashboard to the password made for this deploy, and to neither the old default nor anyone not signed in', async () => {
    const listed = JSON.stringify(await (await fetch(`${dashboard}/api/auth/providers`)).json());
    const provider = /"(?:id|name)":"(basic[^"]*)"/.exec(listed)?.[1] ?? 'basic';
    expect((await fetch(`${dashboard}/api/auth/me`)).status).toBe(401);
    expect((await login(provider, 'hermes123')).status).toBe(401);
    const own = await login(provider, password);
    expect(own.status, await own.clone().text()).toBe(200);
    const cookie = own.headers.getSetCookie().map((line) => line.split(';')[0]!).join('; ');
    expect((await fetch(`${dashboard}/api/auth/me`, { headers: { cookie } })).status).toBe(200);
  });
});
