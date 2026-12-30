import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import type { Server as SocketServer } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { judgeProbe, probed, untilFound, waiting } from '@koala/engine-core/probed';
import { until } from '@koala/engine-core/until';
import { encryptValue, nodeProcesses, nodeStreams, type ClusterMetadata, type DeploymentMetadata } from '../../platform/index.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import { adminEdge } from '../../instances/services/InstanceAddresses.js';
import { MONITORING_CHARTS, monitoringStackEnv } from '../../monitoring/index.js';
import { trustedProxiesOf } from '../../platform/index.js';
import { applyChartCrds } from '../../activities/chart-crds.js';
import { edgeTrusted } from '../../activities/cluster-monitoring.js';
import { keptCharts } from '../testing/kept-charts.js';
import { privateCluster } from '../testing/private-cluster.js';
import { standInGone } from '../lib/exposed-ingress.js';
import { AppExposureService } from './AppExposureService.js';
import { ClusterAccess } from './ClusterAccess.js';
import { localCommands, removeSteps, runSteps, KUBE_TOOLS } from '@koala/provision';
import { memoryReporter, type ContainerContext } from '@koala/provision/testing';
import { edgeCaddy, type EdgeCaddy } from '../../platform/testing/edge-caddy.js';
import { endedBy, untilListed, untilRolledOut } from '../testing/rolled-out.js';
import { localKube } from '../testing/cluster-access.js';

const KEY = 'test-key' as never;
const k3s = await privateCluster(import.meta.filename);
const charts = await keptCharts();
const REPO = resolve(import.meta.dirname, '../../../../..');
const NAMESPACE = `shop-${randomUUID().slice(0, 6)}`;

async function chartEdgeCaddyfile(): Promise<string> {
  const rendered = await localKube.renderChart(['luno', join(REPO, 'charts/instance'), '--set', 'instance.id=i', '--set', 'instance.ownerId=o', '--set', 'instance.rootUrl=https://app.example.com', '--set', 'instance.rootPublicKeys=PEM', '--set', 'instance.registrationCode=c', '--set', 'publicUrl=https://luno.example.com', '--set', 'storage.total=1Gi']);
  const edge = parseAllDocuments(rendered).map((doc) => doc.toJSON() as { kind?: string; metadata?: { name?: string }; data?: Record<string, string> })
    .find((doc) => doc.kind === 'ConfigMap' && doc.metadata?.name === 'luno-edge');
  return edge!.data!.Caddyfile!.replace('admin localhost:2019', 'admin 0.0.0.0:2019');
}

const REACHED_AT = '#!/bin/sh\nprintf \'Content-Type: text/plain\\r\\n\\r\\n%s://%s\' "$HTTP_X_FORWARDED_PROTO" "$HTTP_X_FORWARDED_HOST"\n';

const APP = [
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'reached', namespace: NAMESPACE }, data: { reached: REACHED_AT } },
  {
    apiVersion: 'v1', kind: 'Pod', metadata: { name: 'web', namespace: NAMESPACE, labels: { app: 'shop-live' } },
    spec: {
      containers: [{
        name: 'web', image: 'busybox:1.37',
        command: ['sh', '-c', 'echo from-the-app > /w/index.html && httpd -f -p 80 -h /w'],
        volumeMounts: [{ name: 'reached', mountPath: '/w/cgi-bin' }],
      }],
      volumes: [{ name: 'reached', configMap: { name: 'reached', defaultMode: 0o755 } }],
    },
  },
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'koala-web', namespace: NAMESPACE }, data: { service: 'shop-live', port: '80' } },
].map((doc) => JSON.stringify(doc)).join('\n---\n');

interface HelmRelease { name: string; chart: string; repository: string; version: string; values?: string[]; set?: { name: string; value: string }[] }

async function koalaTraefik(access: ClusterAccess, edgeAddress: string): Promise<void> {
  const out = mkdtempSync(join(tmpdir(), 'koala-cluster-stack-'));
  const trusted = trustedProxiesOf(JSON.parse(await access.kubectl('machine-desk', ['get', 'nodes', '-o', 'json'])) as unknown, edgeAddress);
  const env = monitoringStackEnv({ physicalName: 'desk', kubeconfigPath: join(out, 'kubeconfig'), machine: { url: 'https://root.example/metrics', tokenUrl: 'https://root.example/token', resource: 'metrics' } }, false, [], trusted);
  const synth = await nodeProcesses.run({ command: join(REPO, 'node_modules', '.bin', 'tsx'), args: ['main.ts'], cwd: join(REPO, 'packages', 'cdktf-infra'), env: { ...env, CDKTF_OUTDIR: out } });
  if (synth.code !== 0) throw new Error(`the machine's cluster stack did not synthesize: ${synth.stderr.trim() || synth.stdout.trim()}`);
  const stack = JSON.parse(readFileSync(join(out, 'stacks', 'desk', 'cdk.tf.json'), 'utf8')) as { resource: { helm_release: Record<string, HelmRelease> } };
  const traefik = Object.values(stack.resource.helm_release).find((release) => release.chart === 'traefik');
  if (!traefik) throw new Error('the machine\'s cluster stack installs no Traefik');
  const valueFiles = (traefik.values ?? []).map((values, at) => {
    const file = join(out, `traefik-values-${at}.yaml`);
    writeFileSync(file, values);
    return file;
  });
  await applyChartCrds(access, 'machine-desk', MONITORING_CHARTS.stack, MONITORING_CHARTS.repo);
  await access.helm('machine-desk', [
    'install', traefik.name, traefik.chart, '--repo', traefik.repository, '--version', traefik.version, '--namespace', 'traefik',
    ...valueFiles.flatMap((file) => ['-f', file]),
    ...(traefik.set ?? []).flatMap((value) => ['--set', `${value.name}=${value.value}`]),
  ]);
}

let edge: EdgeCaddy | undefined;
let edgeName = '';
const edgeCtx: ContainerContext = { commands: localCommands(process.env) };
let sites = '';
let admin = '';
let local = '';
let published = '';

function ask(host: string, path = '/', at?: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((done, failed) => {
    const asked = request(`${at ?? local}${path}`, { headers: { ...headers, host } }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => done({ status: response.statusCode ?? 0, body }));
    });
    asked.on('error', failed);
    asked.end();
  });
}

beforeAll(async () => {
  const folder = mkdtempSync(join(tmpdir(), 'koala-edge-'));
  sites = join(folder, 'apps');
  mkdirSync(sites);
  chmodSync(folder, 0o755);
  chmodSync(sites, 0o777);
  edge = edgeCaddy(await chartEdgeCaddyfile(), { folder, publish: [8000, 8080], mounts: [`${sites}:/app/apps/backend/data/caddy/apps:ro`] });
  await runSteps([edge.step], edgeCtx, memoryReporter());
  edgeName = edge.container.name;
  admin = edge.admin();
  local = `http://127.0.0.1:${edge.container.published(8000)}`;
  published = `http://127.0.0.1:${edge.container.published(8080)}`;
});

afterAll(async () => {
  if (edge) await removeSteps([edge.step], edgeCtx, memoryReporter());
  await charts.close();
  await k3s.stop();
});

const MACHINE = { id: 'machine-desk', name: 'desk', machineId: 'desk', status: 'healthy', ownerId: 'bo', createdAt: 't' } as ClusterMetadata;
let shopOnDesk: Promise<string> | undefined;
let edgeAddress = '';

async function traefikNodePort(access: ClusterAccess): Promise<string> {
  return (await access.kubectl('machine-desk', ['get', 'service', 'traefik', '-n', 'traefik', '-o', 'jsonpath={.spec.ports[0].nodePort}'])).trim();
}

async function deskWithShop(db: Awaited<ReturnType<typeof testDatabase>>): Promise<ClusterAccess> {
  const access = new ClusterAccess({ clusters: db.infrastructure, here: { koalaMachineId: 'dev1', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-expose-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, dataKey: KEY, chartSources: charts.url });
  const machine = { ...MACHINE, kubeconfigEnc: encryptValue(k3s.admin, KEY) } as ClusterMetadata;
  await db.infrastructure.saveCluster(machine);
  shopOnDesk ??= (async () => {
    await access.kubectl('machine-desk', ['create', 'namespace', NAMESPACE]);
    await access.kubectl('machine-desk', ['create', 'service', 'clusterip', 'shop-live', '-n', NAMESPACE, '--tcp=80:80']);
    await access.kubectl('machine-desk', ['create', 'namespace', 'traefik']);
    edgeAddress = (await nodeProcesses.run({ command: 'docker', args: ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', edgeName] })).stdout.trim();
    await koalaTraefik(access, edgeAddress);
    await access.apply('machine-desk', APP);
    await untilRolledOut(access.chartCluster('machine-desk'), NAMESPACE, 'pod/web', k3s.ending);
    await traefikRolledOut(access);
    await traefikAnswering(access);
    return k3s.address;
  })();
  await db.infrastructure.saveCluster({ ...machine, meshIp: await shopOnDesk });
  await db.infrastructure.saveDeployment({ id: 'd1abcdef', name: 'Shop', namespace: NAMESPACE, clusterId: 'machine-desk', strategy: 'helm', status: 'running', ownerId: 'bo' } as DeploymentMetadata);
  return access;
}

async function openShopOnThisComputer(): Promise<{ exposure: AppExposureService; access: ClusterAccess }> {
  const db = await testDatabase();
  const access = await deskWithShop(db);
  await db.infrastructure.saveDeployment({ id: 'd1abcdef', name: 'Shop', namespace: NAMESPACE, clusterId: 'machine-desk', strategy: 'helm', status: 'running', ownerId: 'bo', publicAccess: 'public' } as DeploymentMetadata);
  const edge = adminEdge({ name: 'luno', localPort: 8000, sites, adminUrl: admin, caddyfile: join(sites, '..', 'Caddyfile') }, () => undefined);
  return { access, exposure: new AppExposureService(db, { access, getByIdUnscoped: async (id) => (await db.infrastructure.getClusters()).find((c) => c.id === id) }, undefined, { edge, domain: () => 'koala.dev', authBackend: '127.0.0.1:4000' }) };
}

const onceRouted = (...asked: Parameters<typeof ask>): Promise<{ status: number; body: string }> =>
  untilFound(`${asked[0]} to be routed to the app`, async () => {
    const answer = await ask(...asked);
    return answer.status === 404 ? waiting('no route for it yet') : answer;
  }, async () => {
    const edgeState = (await nodeProcesses.run({ command: 'docker', args: ['inspect', '-f', '{{.State.Status}}', edgeName] })).stdout.trim();
    return edgeState === 'running' ? undefined : `the edge ${edgeName} is ${edgeState}`;
  });

async function answeredWhile(work: () => Promise<void>, ...asked: Parameters<typeof ask>): Promise<{ status: number; body: string }[]> {
  let working = true;
  const worked = work().finally(() => { working = false; });
  const answers: { status: number; body: string }[] = [];
  while (working) answers.push(await ask(...asked));
  await worked;
  return answers;
}

const onceGone = (access: ClusterAccess, pods: readonly string[]): Promise<true> =>
  untilListed(access.chartCluster('machine-desk'), `Traefik's earlier pods ${pods.join(', ')} to be gone`, [{ kind: 'Pod', path: '/api/v1/namespaces/traefik/pods' }], (listed) => {
    const left = listed.items.map((item) => item.metadata?.name).filter((name) => name !== undefined && pods.includes(name));
    return left.length ? { waiting: `${left.join(', ')} still there` } : { done: true };
  }, k3s.ending);

async function traefikRolledOut(access: ClusterAccess): Promise<void> {
  await untilRolledOut(access.chartCluster('machine-desk'), 'traefik', 'deployment/traefik', k3s.ending);
}

const traefikPods = async (access: ClusterAccess): Promise<string[]> =>
  (await access.kubectl('machine-desk', ['get', 'pods', '-n', 'traefik', '-o', 'jsonpath={.items[*].metadata.name}'])).split(' ').filter(Boolean);

async function traefikAnswering(access: ClusterAccess): Promise<void> {
  const straight = `http://${k3s.address}:${await traefikNodePort(access)}`;
  const reached = 'the machine\'s port to reach its Traefik';
  await until(reached, endedBy(probed(reached, async () => (await ask('nobody.localhost', '/', straight)).status), [k3s.ending]), judgeProbe);
}

describe('an app exposed on this computer through the instance\'s real edge', () => {
  it('answers at <app>.localhost through the edge from the chart, reaching the app on the person\'s machine at its mesh address, and stops answering once taken away', async () => {
    const { exposure } = await openShopOnThisComputer();

    expect(await ask('shop.localhost:8000')).toEqual({ status: 404, body: 'No app is exposed at this address on this computer.' });
    const exposed = await exposure.exposeLocal('d1abcdef');
    expect(exposed.localExposureUrl).toBe('http://shop.localhost:8000');
    expect(await onceRouted('shop.localhost:8000')).toEqual({ status: 200, body: 'from-the-app\n' });
    expect((await ask('other.localhost:8000')).status).toBe(404);

    await exposure.syncExposedApps();
    expect(await ask('shop.localhost:8000')).toEqual({ status: 200, body: 'from-the-app\n' });

    await exposure.unexposeLocal('d1abcdef');
    expect(await ask('shop.localhost:8000')).toEqual({ status: 404, body: 'No app is exposed at this address on this computer.' });
  });

  it('tells the app the address the person reached it at, through the machine\'s own Traefik, so an app that builds its links from the request sends the person back there', async () => {
    const { exposure } = await openShopOnThisComputer();

    await exposure.exposeLocal('d1abcdef');
    expect(await onceRouted('shop.localhost:8000', '/cgi-bin/reached')).toEqual({ status: 200, body: 'http://shop.localhost:8000' });

    await exposure.unexposeLocal('d1abcdef');
  });

  it('keeps an app deployed before apps named their web Service answering at its address once the Koala it is on is upgraded, and lets the app\'s own stack name it later', async () => {
    const { exposure, access } = await openShopOnThisComputer();
    await access.kubectl('machine-desk', ['delete', 'configmap', 'koala-web', '-n', NAMESPACE]);
    await access.apply('machine-desk', JSON.stringify({
      apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { name: 'app', namespace: NAMESPACE },
      spec: { ingressClassName: 'traefik', rules: [{ host: `${NAMESPACE}.apps.local`, http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'shop-live', port: { number: 80 } } } }] } }] },
    }));

    await exposure.exposeLocal('d1abcdef');
    expect(await onceRouted('shop.localhost:8000', '/cgi-bin/reached')).toEqual({ status: 200, body: 'http://shop.localhost:8000' });
    const named = async () => (await access.kubectl('machine-desk', ['get', 'configmap', 'koala-web', '-n', NAMESPACE, '--ignore-not-found', '-o', 'jsonpath={.data.service}:{.data.port}'])).trim();
    expect(await named()).toBe('shop-live:80');

    await access.kubectl('machine-desk', standInGone(NAMESPACE));
    expect(await named()).toBe('');
    await access.kubectl('machine-desk', ['create', 'configmap', 'koala-web', '-n', NAMESPACE, '--from-literal=service=shop-live', '--from-literal=port=80']);
    await access.kubectl('machine-desk', standInGone(NAMESPACE));
    expect(await named()).toBe('shop-live:80');

    await access.kubectl('machine-desk', ['delete', 'ingress', 'app', '-n', NAMESPACE]);
    await exposure.unexposeLocal('d1abcdef');
    expect((await access.kubectl('machine-desk', ['get', 'ingress', '-n', NAMESPACE, '-o', 'name'])).trim()).toBe('');
  });

  it('believes no one but the edge: a request straight to the machine\'s Traefik cannot say it came over https or from another address', async () => {
    const { exposure, access } = await openShopOnThisComputer();
    const straight = `http://${k3s.address}:${await traefikNodePort(access)}`;

    await exposure.exposeLocal('d1abcdef');
    expect(await onceRouted('shop.localhost', '/cgi-bin/reached', straight, { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'shop-luno.koala.dev' }))
      .toEqual({ status: 200, body: 'http://shop.localhost' });
    await exposure.unexposeLocal('d1abcdef');
  });

  it('tells a Traefik set up before Koala named the proxies it believes which they are, in place, keeping every other setting it has', async () => {
    const { exposure, access } = await openShopOnThisComputer();
    const asInstalled = await traefikPods(access);
    const installed = (JSON.parse(await access.helm('machine-desk', ['list', '-n', 'traefik', '-o', 'json'])) as { chart: string }[])[0]!.chart.slice('traefik-'.length);
    await access.helm('machine-desk', [
      'upgrade', 'traefik', 'traefik', '--repo', 'https://traefik.github.io/charts', '--version', installed, '-n', 'traefik', '--reuse-values',
      '--set-json', 'ports.web.forwardedHeaders.trustedIPs=[]', '--set-json', 'ports.websecure.forwardedHeaders.trustedIPs=[]', '--set', 'service.spec.externalTrafficPolicy=Cluster',
    ]);
    await traefikRolledOut(access);
    await onceGone(access, asInstalled);
    await traefikAnswering(access);
    await exposure.exposePublic('d1abcdef');
    expect(await onceRouted('shop-luno.koala.dev', '/cgi-bin/reached', published)).toEqual({ status: 200, body: 'http://shop-luno.koala.dev' });

    const desk = { reach: await access.reach('machine-desk'), edgeFrom: edgeAddress };
    const before = await traefikPods(access);
    const answers = await answeredWhile(async () => {
      expect(await edgeTrusted({ access }, desk)).toBe('applied');
      await traefikRolledOut(access);
      await onceGone(access, before);
    }, 'shop-luno.koala.dev', '/cgi-bin/reached', published);
    expect(answers.filter(({ status }) => status !== 200)).toEqual([]);
    expect(answers.length).toBeGreaterThan(10);
    expect(await edgeTrusted({ access }, desk)).toBe('already');
    expect(await ask('shop-luno.koala.dev', '/cgi-bin/reached', published)).toEqual({ status: 200, body: 'https://shop-luno.koala.dev' });
    expect(JSON.parse(await access.helm('machine-desk', ['get', 'values', 'traefik', '-n', 'traefik', '-o', 'json']))).toMatchObject({ ingressClass: { enabled: true }, metrics: { prometheus: { addServicesLabels: true } } });

    await exposure.unexposePublic('d1abcdef');
  });

  it('gives a public app an address no other app of the instance holds, and keeps the path the person sets on its link', async () => {
    const db = await testDatabase();
    const access = await deskWithShop(db);
    await db.infrastructure.saveDeployment({ id: 'other', name: 'shop!', namespace: 'shop-other0', clusterId: 'machine-desk', strategy: 'helm', status: 'running', ownerId: 'bo', publicHostname: 'shop-luno.koala.dev' } as DeploymentMetadata);
    const told: string[] = [];
    const io = { to: (room: string) => ({ emit: (event: string) => { told.push(`${room} ${event}`); return true; } }) } as unknown as SocketServer;
    const edge = adminEdge({ name: 'luno', localPort: 8000, sites, adminUrl: admin, caddyfile: join(sites, '..', 'Caddyfile') }, () => undefined);
    const exposure = new AppExposureService(db, { access, getByIdUnscoped: async (id) => (await db.infrastructure.getClusters()).find((c) => c.id === id) }, io, { edge, domain: () => 'koala.dev', authBackend: '127.0.0.1:4000' });

    expect(await exposure.exposePublic('d1abcdef')).toMatchObject({ publicHostname: 'shop-2-luno.koala.dev', publicExposureUrl: 'https://shop-2-luno.koala.dev' });
    expect(await exposure.updateExposurePath('d1abcdef', ' admin ')).toMatchObject({ exposurePath: '/admin' });
    expect((await db.infrastructure.getDeployments()).find((dep) => dep.id === 'd1abcdef')).toMatchObject({ publicHostname: 'shop-2-luno.koala.dev', exposurePath: '/admin' });
    expect(told).toEqual(['user:bo deployment-updated', 'user:bo deployment-updated']);

    await exposure.unexposePublic('d1abcdef');
  });
});
