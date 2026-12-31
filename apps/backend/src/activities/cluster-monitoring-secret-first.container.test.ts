import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waiting, untilFound, KUBE_TOOLS } from '@koala/provision';
import { METRICS_CLIENT_SECRET, metricsClientManifest } from '@koala/engine-core/root-client';
import { nodeProcesses, nodeStreams } from '../platform/index.js';
import { ClusterAccess, InfrastructureService, startedMachine, terraformPlacesFor, type Reach } from '../infrastructure/index.js';
import { keptCharts } from '../infrastructure/testing/kept-charts.js';
import { privateCluster, type PrivateCluster } from '../infrastructure/testing/private-cluster.js';
import { untilRolledOut } from '../infrastructure/testing/rolled-out.js';
import { testDataDir } from '../platform/testing/data-dir.js';
import { koalaClusterMonitoring } from '../monitoring/index.js';
import { installClusterMonitoring } from './cluster-monitoring.js';

const STAND_IN = 'root-stand-in';
const RESOURCE = 'urn:koala:instance:inst-1';
const NEVER_RUNS = new Set(['ImagePullBackOff', 'ErrImagePull', 'CrashLoopBackOff', 'CreateContainerConfigError', 'InvalidImageName']);

const SERVING = `
import base64, json, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs
basic = 'Basic ' + base64.b64encode((os.environ['CLIENT_ID'] + ':' + os.environ['CLIENT_SECRET']).encode()).decode()
seen = []
class Answer(BaseHTTPRequestHandler):
    def reply(self, code, value):
        data = json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if self.path == '/token':
            form = parse_qs(body.decode())
            if self.headers.get('Authorization') != basic or form.get('grant_type') != ['client_credentials']:
                seen.append({'refused': 'token'})
                return self.reply(401, {'error': 'invalid_client'})
            return self.reply(200, {'access_token': 'issued-for-' + form.get('resource', [''])[0] + '-' + ' '.join(form.get('scope', [])), 'token_type': 'Bearer', 'expires_in': 300})
        if self.path == '/write':
            seen.append({'authorization': self.headers.get('Authorization'), 'bytes': len(body)})
            self.send_response(204)
            self.end_headers()
            return
        self.reply(404, {})
    def do_GET(self):
        self.reply(200, seen)
ThreadingHTTPServer(('', 8080), Answer).serve_forever()
`;

interface Seen { authorization?: string; bytes?: number; refused?: string }

interface FreshCluster { k3s: PrivateCluster; access: ClusterAccess; reach: Reach; infra: InfrastructureService }

const charts = await keptCharts();
afterAll(() => charts.close());

async function freshCluster(file: string): Promise<FreshCluster> {
  const k3s = await privateCluster(file);
  const access = new ClusterAccess({
    here: { koalaMachineId: 'desk', root: false },
    folder: mkdtempSync(join(tmpdir(), 'koala-monitoring-')),
    processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: k3s.account, chartSources: charts.url,
  });
  const dataDir = testDataDir();
  mkdirSync(dataDir, { recursive: true });
  return { k3s, access, reach: startedMachine('machine-desk', k3s.admin), infra: new InfrastructureService(terraformPlacesFor({ kind: 'local' }, dataDir, charts.url)) };
}

const agentPutsItsSecret = async (access: ClusterAccess, reach: Reach, client: { clientId: string; clientSecret: string }) => {
  await access.apply(reach, metricsClientManifest(client));
};

const seenBy = async (access: ClusterAccess, reach: Reach): Promise<Seen[]> =>
  JSON.parse(await access.kubectl(reach, ['exec', '-n', STAND_IN, 'root', '--', 'python3', '-c', 'import urllib.request; print(urllib.request.urlopen("http://localhost:8080/seen").read().decode())'])) as Seen[];

async function prometheusHopeless(access: ClusterAccess, reach: Reach): Promise<string | undefined> {
  const pods = JSON.parse(await access.kubectl(reach, ['get', 'pods', '-n', 'monitoring', '-o', 'json'])) as { items: { metadata: { name: string }; status?: { containerStatuses?: { state?: { waiting?: { reason?: string; message?: string } } }[] } }[] };
  for (const pod of pods.items) {
    for (const status of pod.status?.containerStatuses ?? []) {
      const reason = status.state?.waiting?.reason;
      if (reason && NEVER_RUNS.has(reason)) return `${pod.metadata.name} can never run: ${reason} ${status.state?.waiting?.message ?? ''}`;
    }
  }
  return undefined;
}

describe('a machine\'s monitoring set up on a cluster where the machine\'s agent put its Secret first', () => {
  let cluster: FreshCluster;
  const client = { clientId: 'metrics.desk', clientSecret: randomBytes(16).toString('hex') };

  beforeAll(async () => {
    cluster = await freshCluster(import.meta.filename);
    const { access, reach, infra } = cluster;
    await access.kubectl(reach, ['create', 'namespace', STAND_IN]);
    await access.apply(reach, JSON.stringify({
      apiVersion: 'v1', kind: 'Pod', metadata: { name: 'root', namespace: STAND_IN, labels: { app: 'root' } },
      spec: { containers: [{ name: 'root', image: 'python:3.12-slim', command: ['python3', '-c', SERVING], env: [{ name: 'CLIENT_ID', value: client.clientId }, { name: 'CLIENT_SECRET', value: client.clientSecret }], ports: [{ containerPort: 8080 }], readinessProbe: { tcpSocket: { port: 8080 } } }] },
    }));
    await access.apply(reach, JSON.stringify({ apiVersion: 'v1', kind: 'Service', metadata: { name: 'root', namespace: STAND_IN }, spec: { selector: { app: 'root' }, ports: [{ port: 8080 }] } }));
    await untilRolledOut(access.chartCluster(reach), STAND_IN, 'pod/root', cluster.k3s.ending);
    await agentPutsItsSecret(access, reach, client);
    const at = `http://root.${STAND_IN}.svc.cluster.local:8080`;
    await installClusterMonitoring({ access, infra }, { physicalName: 'machine-desk', reach, pool: false, machine: { url: `${at}/write`, tokenUrl: `${at}/token`, resource: RESOURCE } });
  });

  afterAll(async () => {
    await cluster?.k3s.stop();
  });

  it('remote-writes from its Prometheus with a token it took from root with that Secret', async () => {
    const { access, reach } = cluster;
    const written = await untilFound('the machine\'s Prometheus to remote-write to its Koala', async () => {
      const seen = await seenBy(access, reach);
      const write = seen.find((each) => each.authorization);
      return write ?? waiting(`it has written ${seen.length} times`);
    }, async () => {
      const seen = await seenBy(access, reach);
      if (seen.some((each) => each.refused)) return 'root refused the token request its Prometheus made with the Secret';
      return prometheusHopeless(access, reach);
    });
    expect(written.authorization).toBe(`Bearer issued-for-${RESOURCE}-koala:metrics`);
    expect(written.bytes).toBeGreaterThan(0);
  });

  it('takes over the namespace and keeps the agent\'s Secret in it', async () => {
    const { access, reach } = cluster;
    expect(await access.kubectl(reach, ['get', 'secret', METRICS_CLIENT_SECRET.name, '-n', METRICS_CLIENT_SECRET.namespace, '-o', 'jsonpath={.metadata.name}'])).toBe(METRICS_CLIENT_SECRET.name);
  });
});

describe('Koala\'s own monitoring, on the machine Koala runs on, set up where the machine\'s agent put its Secret first', () => {
  let cluster: FreshCluster;
  let kept: string;
  let installed: unknown;
  const observability = new Error('the observability stack is left out: promtail in a vcluster finds no logs under the host\'s pod folders, so it never becomes ready there');

  beforeAll(async () => {
    cluster = await freshCluster(`${import.meta.filename}-koala`);
    const { access, reach, infra } = cluster;
    await agentPutsItsSecret(access, reach, { clientId: 'metrics.desk', clientSecret: randomBytes(16).toString('hex') });
    kept = await access.kubectl(reach, ['get', 'secret', METRICS_CLIENT_SECRET.name, '-n', METRICS_CLIENT_SECRET.namespace, '-o', 'jsonpath={.metadata.uid}']);
    const applies = infra.deploy.bind(infra);
    infra.deploy = async (stack, options) => {
      if (stack.endsWith('-observability')) throw observability;
      return applies(stack, options);
    };
    installed = await installClusterMonitoring({ access, infra }, koalaClusterMonitoring(false, reach)).then(() => 'installed', (err: unknown) => err);
  });

  afterAll(async () => {
    await cluster?.k3s.stop();
  });

  it('stops where the observability stack is left out, with its reason', () => {
    expect(installed).toBe(observability);
  });

  it('takes over the namespace and keeps the agent\'s Secret in it', async () => {
    const { access, reach } = cluster;
    expect(await access.kubectl(reach, ['get', 'secret', METRICS_CLIENT_SECRET.name, '-n', METRICS_CLIENT_SECRET.namespace, '-o', 'jsonpath={.metadata.uid}'])).toBe(kept);
  });

  it('rolls its cluster stack\'s Prometheus out', async () => {
    const { access, reach } = cluster;
    expect(await access.kubectl(reach, ['get', 'statefulsets', '-n', 'monitoring', '-l', 'app.kubernetes.io/name=prometheus', '-o', 'jsonpath={.items[0].status.readyReplicas}'])).toBe('1');
  });
});
