import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { waiting, untilFound, KUBE_TOOLS } from '@koala/provision';
import { LOKI_STORE, LOKI_VALUES, LOGGING_NETWORK_POLICIES } from 'cdktf-infra/logging-values';
import { nodeProcesses, nodeStreams } from '../platform/index.js';
import { ClusterAccess, startedMachine, type InfrastructureService, type Reach } from '../infrastructure/index.js';
import { keptCharts, type KeptCharts } from '../infrastructure/testing/kept-charts.js';
import { privateCluster, type PrivateCluster } from '../infrastructure/testing/private-cluster.js';
import { untilRolledOut } from '../infrastructure/testing/rolled-out.js';
import { installClusterMonitoring } from './cluster-monitoring.js';

interface Pin { kind: string; name: string; version: string; source: string }
const lokiChart = (JSON.parse(readFileSync(new URL('../../../../dependencies.pins.json', import.meta.url), 'utf8')) as { components: Pin[] }).components
  .find((pin) => pin.kind === 'chart' && pin.name === 'loki')!;

const MONITORING = 'monitoring';
const PROBE = 'loki-store-probe';
const STORE = `http://${LOKI_STORE.statefulSet}.${MONITORING}.svc.cluster.local:9000`;
const LOKI = `http://loki.${MONITORING}.svc.cluster.local:3100`;
const PUBLISHED = { root: { user: 'root-user', password: 'supersecretpassword' }, logs: { user: 'logs-user', password: 'supersecretpassword' } };
const REFUSED_BY_STORE = /InvalidAccessKeyId|SignatureDoesNotMatch|AccessDenied|failed to flush/;

const BEFORE = {
  ...LOKI_VALUES,
  singleBinary: { replicas: LOKI_VALUES.singleBinary.replicas, resources: LOKI_VALUES.singleBinary.resources },
  minio: { enabled: true, environment: { MINIO_UPDATE: 'off' } },
};

let k3s: PrivateCluster;
let charts: KeptCharts;
let access: ClusterAccess;
let reach: Reach;
let folder: string;
let chunksBefore: string[];

const helmValues = (name: string, values: unknown): string => {
  const file = join(folder, `${name}.json`);
  writeFileSync(file, JSON.stringify(values));
  return file;
};

const installLoki = (values: unknown, verb: 'install' | 'upgrade') =>
  access.helm(reach, [verb, 'loki', 'loki', '--repo', lokiChart.source, '--version', lokiChart.version, '-n', MONITORING, ...(verb === 'install' ? ['--create-namespace'] : []), '-f', helmValues(verb, values)]);

interface Seat { namespace: string; name: string; labels: Record<string, string> }
const OUTSIDER: Seat = { namespace: PROBE, name: 'outsider', labels: { app: 'shop' } };
const INSIDER: Seat = { namespace: MONITORING, name: 'insider', labels: { 'app.kubernetes.io/instance': 'loki', 'app.kubernetes.io/component': 'single-binary' } };
let seat: Seat = OUTSIDER;

const probe = (script: string, from = seat) => access.kubectl(reach, ['exec', '-n', from.namespace, from.name, '--', 'sh', '-c', script]);

const signsIn = async (user: string, password: string): Promise<boolean> =>
  (await probe(`mc alias set store ${STORE} '${user}' '${password}' >/dev/null 2>&1 && echo accepted || echo refused`)).trim() === 'accepted';

const chunks = async (user: string, password: string): Promise<string[]> =>
  (await probe(`mc alias set store ${STORE} '${user}' '${password}' >/dev/null && mc ls --recursive --json store/chunks`))
    .split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { key: string }).key);

const reachesStore = async (from: Seat): Promise<boolean> =>
  (await probe(`curl -s --connect-timeout 5 -o /dev/null ${STORE}/minio/health/live && echo reached || echo refused`, from)).trim() === 'reached';

const podAt = async (at: Seat): Promise<void> => {
  await access.apply(reach, JSON.stringify({
    apiVersion: 'v1', kind: 'Pod', metadata: { name: at.name, namespace: at.namespace, labels: at.labels },
    spec: { containers: [{ name: 'probe', image: LOKI_STORE.image, command: ['sleep', 'infinity'] }] },
  }));
  await untilRolledOut(access.chartCluster(reach), at.namespace, `pod/${at.name}`, k3s.ending);
};

const storeRefusedLoki = async (): Promise<string | undefined> => {
  const logs = await access.kubectl(reach, ['logs', '-n', MONITORING, 'statefulset/loki', '-c', 'loki', '--since=10m']);
  return logs.split('\n').find((line) => REFUSED_BY_STORE.test(line));
};

const pushAndFlush = async (line: string): Promise<void> => {
  await untilFound('Loki to answer at its Service', async () => {
    const said = (await probe(`curl -s --connect-timeout 5 -o /dev/null ${LOKI}/ready && echo answered || echo "curl ended with $?"`)).trim();
    return said === 'answered' ? said : waiting(said);
  }, storeRefusedLoki);
  const at = `${Date.now()}000000`;
  await probe(`curl -sf -XPOST ${LOKI}/loki/api/v1/push -H 'Content-Type: application/json' --data-binary '{"streams":[{"stream":{"job":"loki-store"},"values":[["${at}","${line}"]]}]}' && curl -sf -XPOST ${LOKI}/flush`);
};

const untilChunks = (what: string, user: string, password: string, more: number) =>
  untilFound(what, async () => {
    const found = await chunks(user, password);
    return found.length > more ? found : waiting(`the chunks bucket holds ${found.length}`);
  }, storeRefusedLoki);

const storeSignIn = async () => {
  const read = async (key: string) => Buffer.from(await access.kubectl(reach, ['get', 'secret', LOKI_STORE.secret, '-n', MONITORING, '-o', `jsonpath={.data.${key}}`]), 'base64').toString('utf8');
  return { user: await read('rootUser'), password: await read('rootPassword') };
};

beforeAll(async () => {
  k3s = await privateCluster(import.meta.filename);
  folder = mkdtempSync(join(tmpdir(), 'koala-loki-store-'));
  charts = await keptCharts();
  access = new ClusterAccess({ here: { koalaMachineId: 'desk', root: false }, folder, processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: k3s.account, chartSources: charts.url });
  reach = startedMachine('machine-desk', k3s.admin);

  await installLoki(BEFORE, 'install');
  await access.kubectl(reach, ['create', 'namespace', PROBE]);
  await podAt(OUTSIDER);
  await untilRolledOut(access.chartCluster(reach), MONITORING, `statefulset/${LOKI_STORE.statefulSet}`, k3s.ending);
  await untilRolledOut(access.chartCluster(reach), MONITORING, 'statefulset/loki', k3s.ending);
  await pushAndFlush('written while the store took the published sign-in of the chart');
  chunksBefore = await untilChunks('Loki to flush a chunk to the store it was installed with', PUBLISHED.root.user, PUBLISHED.root.password, 0);

  const infra = mock<InfrastructureService>();
  infra.deploy.mockImplementation(async (stack) => {
    if (stack.endsWith('-observability')) await installLoki(LOKI_VALUES, 'upgrade');
    return { stdout: '', logFile: '' };
  });
  await installClusterMonitoring({ access, infra }, { physicalName: 'machine-desk', reach });
  for (const policy of Object.values(LOGGING_NETWORK_POLICIES)) await access.apply(reach, JSON.stringify({ apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', ...policy }));
  await installLoki(LOKI_VALUES, 'upgrade');
  await podAt(INSIDER);
  seat = INSIDER;
});

afterAll(async () => {
  await charts?.close();
  await k3s?.stop();
});

describe('Loki\'s object store on a cluster that ran the chart\'s own, once Koala brings its monitoring up to date', () => {
  it('runs the store build Koala pins, by its digest', async () => {
    expect(await access.kubectl(reach, ['get', 'statefulset', LOKI_STORE.statefulSet, '-n', MONITORING, '-o', 'jsonpath={.spec.template.spec.containers[0].image}'])).toBe(LOKI_STORE.image);
  });

  it('keeps every chunk written before, under the sign-in Koala made for this cluster', async () => {
    const { user, password } = await storeSignIn();
    expect(await chunks(user, password)).toEqual(expect.arrayContaining(chunksBefore));
  });

  it('has Loki write its new chunks with that same sign-in', async () => {
    const { user, password } = await storeSignIn();
    const now = await chunks(user, password);
    await pushAndFlush('written once Koala made the sign-in of the store');
    const after = await untilChunks('Loki to flush a chunk with the sign-in Koala made', user, password, now.length);
    expect(after.length).toBeGreaterThan(now.length);
  });

  it('answers only Loki and the job that makes its buckets, never a pod elsewhere on the cluster', async () => {
    expect(await reachesStore(INSIDER)).toBe(true);
    expect(await reachesStore(OUTSIDER)).toBe(false);
  });

  it('refuses the sign-ins the chart publishes, its root and the logs user it used to make', async () => {
    expect(await signsIn(PUBLISHED.root.user, PUBLISHED.root.password)).toBe(false);
    expect(await signsIn(PUBLISHED.logs.user, PUBLISHED.logs.password)).toBe(false);
    const { user, password } = await storeSignIn();
    expect(await signsIn(user, password)).toBe(true);
  });
});
