import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import type { Server as SocketServer } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { encryptValue, nodeProcesses, nodeStreams, type ClusterMetadata, type DeploymentMetadata } from '../../platform/index.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import { adminEdge } from '../../instances/services/InstanceAddresses.js';
import { privateCluster } from '../testing/private-cluster.js';
import { AppExposureService } from './AppExposureService.js';
import { ClusterAccess } from './ClusterAccess.js';
import { localCommands, removeSteps, runSteps, KUBE_TOOLS } from '@koala/provision';
import { memoryReporter, type ContainerContext } from '@koala/provision/testing';
import { edgeCaddy, type EdgeCaddy } from '../../platform/testing/edge-caddy.js';
import { untilRolledOut } from '../testing/rolled-out.js';

const KEY = 'test-key' as never;
const k3s = await privateCluster(import.meta.filename);
const REPO = resolve(import.meta.dirname, '../../../../..');
const NAMESPACE = `shop-${randomUUID().slice(0, 6)}`;

function chartEdgeCaddyfile(): string {
  const rendered = execFileSync(join(REPO, 'bin/helm'), ['template', 'luno', join(REPO, 'charts/instance'), '--set', 'instance.id=i', '--set', 'instance.ownerId=o', '--set', 'instance.rootUrl=https://app.example.com', '--set', 'instance.rootPublicKeys=PEM', '--set', 'instance.registrationCode=c', '--set', 'publicUrl=https://luno.example.com', '--set', 'storage.total=1Gi'], { encoding: 'utf8' });
  const edge = parseAllDocuments(rendered).map((doc) => doc.toJSON() as { kind?: string; metadata?: { name?: string }; data?: Record<string, string> })
    .find((doc) => doc.kind === 'ConfigMap' && doc.metadata?.name === 'luno-edge');
  return edge!.data!.Caddyfile!.replace('admin localhost:2019', 'admin 0.0.0.0:2019');
}

const POD = `apiVersion: v1
kind: Pod
metadata: {name: web, namespace: traefik, labels: {app: web}}
spec:
  containers:
  - name: web
    image: busybox:1.37
    command: [sh, -c, "mkdir /w && echo from-the-app > /w/index.html && httpd -f -p 80 -h /w"]
---
apiVersion: v1
kind: Service
metadata: {name: traefik, namespace: traefik}
spec:
  type: NodePort
  selector: {app: web}
  ports: [{name: web, port: 80, targetPort: 80}]
`;

let edge: EdgeCaddy | undefined;
let edgeName = '';
const edgeCtx: ContainerContext = { commands: localCommands(process.env) };
let sites = '';
let admin = '';
let local = '';

function ask(host: string): Promise<{ status: number; body: string }> {
  return new Promise((done, failed) => {
    const asked = request(`${local}/`, { headers: { host } }, (response) => {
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
  edge = edgeCaddy(chartEdgeCaddyfile(), { folder, publish: [8000], mounts: [`${sites}:/app/apps/backend/data/caddy/apps:ro`] });
  await runSteps([edge.step], edgeCtx, memoryReporter());
  edgeName = edge.container.name;
  admin = edge.admin();
  local = `http://127.0.0.1:${edge.container.published(8000)}`;
});

afterAll(async () => {
  if (edge) await removeSteps([edge.step], edgeCtx, memoryReporter());
  await k3s.stop();
});

const MACHINE = { id: 'machine-desk', name: 'desk', provider: 'machine', machineId: 'desk', status: 'healthy', ownerId: 'bo', createdAt: 't' } as ClusterMetadata;
let shopOnDesk: Promise<string> | undefined;

async function deskWithShop(db: Awaited<ReturnType<typeof testDatabase>>): Promise<ClusterAccess> {
  const access = new ClusterAccess({ clusters: db.infrastructure, here: { koalaMachineId: 'dev1', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-expose-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, dataKey: KEY });
  const machine = { ...MACHINE, kubeconfigEnc: encryptValue(k3s.admin, KEY) } as ClusterMetadata;
  await db.infrastructure.saveCluster(machine);
  shopOnDesk ??= (async () => {
    await access.kubectl('machine-desk', ['create', 'namespace', NAMESPACE]);
    await access.kubectl('machine-desk', ['create', 'service', 'clusterip', 'shop-live', '-n', NAMESPACE, '--tcp=80:80']);
    await access.kubectl('machine-desk', ['create', 'namespace', 'traefik']);
    await access.apply('machine-desk', POD);
    await untilRolledOut(access.chartCluster('machine-desk'), 'traefik', 'pod/web', k3s.ending);
    const nodeAddress = k3s.address;
    const nodePort = (await access.kubectl('machine-desk', ['get', 'service', 'traefik', '-n', 'traefik', '-o', 'jsonpath={.spec.ports[0].nodePort}'])).trim();
    while ((await nodeProcesses.run({ command: 'docker', args: ['exec', edgeName, 'wget', '-q', '-T', '5', '-O', '-', `http://${nodeAddress}:${nodePort}/`] })).stdout !== 'from-the-app\n') {
      const edgeState = (await nodeProcesses.run({ command: 'docker', args: ['inspect', '-f', '{{.State.Status}}', edgeName] })).stdout.trim();
      if (edgeState !== 'running') throw new Error(`the edge ${edgeName} is ${edgeState}`);
      await new Promise((done) => setTimeout(done, 200));
    }
    return nodeAddress;
  })();
  await db.infrastructure.saveCluster({ ...machine, meshIp: await shopOnDesk });
  await db.infrastructure.saveDeployment({ id: 'd1abcdef', name: 'Shop', namespace: NAMESPACE, clusterId: 'machine-desk', strategy: 'helm', status: 'running', ownerId: 'bo' } as DeploymentMetadata);
  return access;
}

describe('an app exposed on this computer through the instance\'s real edge', () => {
  it('answers at <app>.localhost through the edge from the chart, reaching the app on the person\'s machine at its mesh address, and stops answering once taken away', async () => {
    const db = await testDatabase();
    const access = await deskWithShop(db);
    await db.infrastructure.saveDeployment({ id: 'd1abcdef', name: 'Shop', namespace: NAMESPACE, clusterId: 'machine-desk', strategy: 'helm', status: 'running', ownerId: 'bo', publicAccess: 'public' } as DeploymentMetadata);

    const edge = adminEdge({ name: undefined, localPort: 8000, sites, adminUrl: admin, caddyfile: join(sites, '..', 'Caddyfile') }, () => undefined);
    const exposure = new AppExposureService(db, { access, getByIdUnscoped: async (id) => (await db.infrastructure.getClusters()).find((c) => c.id === id) }, undefined, { edge });

    expect(await ask('shop.localhost:8000')).toEqual({ status: 404, body: 'No app is exposed at this address on this computer.' });
    const exposed = await exposure.exposeLocal('d1abcdef');
    expect(exposed.localExposureUrl).toBe('http://shop.localhost:8000');
    expect(await ask('shop.localhost:8000')).toEqual({ status: 200, body: 'from-the-app\n' });
    expect((await ask('other.localhost:8000')).status).toBe(404);

    await exposure.syncExposedApps();
    expect(await ask('shop.localhost:8000')).toEqual({ status: 200, body: 'from-the-app\n' });

    await exposure.unexposeLocal('d1abcdef');
    expect(await ask('shop.localhost:8000')).toEqual({ status: 404, body: 'No app is exposed at this address on this computer.' });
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
