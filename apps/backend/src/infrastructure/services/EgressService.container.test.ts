import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { reopening } from '@koala/engine-core/reopening';
import { EgressRefusals } from '../../engine/services/EgressRefusals.js';
import { REFUSED_OFTEN, sandboxNotes } from '../../engine/lib/egress-refusals.js';
import { poisoningServiceOn } from '../../engine/testing/poisoning-service.js';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { emptiedEachTime, testDatabase } from '../../platform/lib/test-database.js';
import { egressBehaviour } from '../testing/egress-behaviour.js';
import { privateCluster, type PrivateCluster } from '../testing/private-cluster.js';
import { ClusterAccess } from './ClusterAccess.js';
import { untilListed, untilRolledOut } from '../testing/rolled-out.js';
import { EgressProxyService, PROXY_NAMESPACE } from './EgressProxyService.js';
import { EgressService } from './EgressService.js';
import { KUBE_TOOLS } from '@koala/provision';

egressBehaviour(await emptiedEachTime());

const PROXY_MANIFEST = resolve(import.meta.dirname, '../../../../../k8s/koala-egress/egress-proxy.yaml');

describe('the egress proxy on a real cluster', () => {
  let k3s: PrivateCluster;
  const admin = (...args: string[]): Promise<string> => k3s.kubectl(args);

  beforeAll(async () => {
    k3s = await privateCluster(import.meta.filename);
    await admin('create', 'namespace', PROXY_NAMESPACE);
    await admin('create', 'configmap', 'egress-grants', '-n', PROXY_NAMESPACE, '--from-literal=passwd=', '--from-literal=acls.conf=');
    await admin('apply', '-f', PROXY_MANIFEST);
    await untilRolledOut(k3s.cluster, PROXY_NAMESPACE, 'deployment/egress-proxy', k3s.ending);
  });

  afterAll(async () => { await k3s?.stop(); });

  const asks = (request: string, times = 1): Promise<string> => admin('exec', 'deploy/sandbox', '--', 'bash', '-c',
    `for at in $(seq ${times}); do exec 3<>/dev/tcp/egress-proxy.${PROXY_NAMESPACE}.svc.cluster.local/8888; printf '${request}\\r\\n\\r\\n' >&3; read -r said <&3; echo "$said"; done`);

  const proxyLog = async (): Promise<Record<string, unknown>[]> => (await admin('logs', '-n', PROXY_NAMESPACE, 'deployment/egress-proxy', '-c', 'squid'))
    .split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as Record<string, unknown>);

  it('keeps each destination asked for with its verdict and the sandbox\'s own address, and never a path, a query or a header', async () => {
    const objects = parseAllDocuments(readFileSync(PROXY_MANIFEST, 'utf8')).map((document) => document.toJS() as { kind?: string; spec?: { template: { spec: { containers: { image: string }[] } } } });
    const image = objects.find((object) => object.kind === 'Deployment')!.spec!.template.spec.containers[0]!.image;
    const labels = { app: 'koala-workspace' };
    const manifest = join(mkdtempSync(join(tmpdir(), 'koala-sandbox-')), 'sandbox.json');
    writeFileSync(manifest, JSON.stringify({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'sandbox', namespace: 'default' },
      spec: {
        selector: { matchLabels: labels },
        template: {
          metadata: { labels, annotations: sandboxNotes({ runId: 'run:1', ownerId: 'owner', agent: 'executor' }) },
          spec: { terminationGracePeriodSeconds: 0, containers: [{ name: 'sandbox', image, command: ['sleep', 'infinity'] }] },
        },
      },
    }));
    await admin('apply', '-f', manifest);
    await untilRolledOut(k3s.cluster, 'default', 'deployment/sandbox', k3s.ending);
    const address = (await admin('get', 'pods', '-l', 'app=koala-workspace', '-o', 'jsonpath={.items[0].status.podIP}')).trim();

    expect(await asks('CONNECT 10.0.0.1:443 HTTP/1.1')).toContain('403');
    expect(await asks('GET http://plain.example/private/path?key=hidden HTTP/1.1\\r\\nHost: plain.example\\r\\nX-Mine: hidden')).toContain('403');

    const kept = await proxyLog();
    expect(kept).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: address, method: 'CONNECT', host: '10.0.0.1', port: '443', verdict: 'TCP_DENIED', status: 403, time: expect.stringMatching(/^\d\d\/\w{3}\/\d{4}:[\d:]+ UTC$/) as unknown }),
      expect.objectContaining({ from: address, method: 'GET', host: 'plain.example', port: '80', status: 403 }),
    ]));
    expect(JSON.stringify(kept)).not.toMatch(/private|hidden/);
    expect(kept.filter((line) => line.host === '-'), 'the readiness probe fills the log').toEqual([]);
  });

  it('tells a sandbox\'s owner once it is refused again and again, naming the run and where it wanted to go', async () => {
    const db = await testDatabase();
    const access = new ClusterAccess({ clusters: db.infrastructure, here: { koalaMachineId: 'home', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-egress-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: k3s.account });
    const { poisoning, push } = await poisoningServiceOn(db, { index: async () => undefined, unindex: async () => undefined });
    let noted: () => void = () => undefined;
    const told = new Promise<void>((done) => { noted = done; });
    const refusals = new EgressRefusals({ kube: access, poisoning: { refused: async (found) => { await poisoning.refused(found); noted(); } } });
    await asks('CONNECT 10.0.0.2:8443 HTTP/1.1', REFUSED_OFTEN);
    expect((await proxyLog()).filter((line) => line.host === '10.0.0.2')).toHaveLength(REFUSED_OFTEN);
    const following = refusals.follow();
    await Promise.race([told, following.then(() => { throw new Error('the proxy\'s log stopped being followed'); })]);
    refusals.stop();
    await following;
    await poisoning.tellNew();
    expect(push).toHaveBeenCalledTimes(1);
    const [signal] = await poisoning.list('owner', { open: true, runIds: ['run:1'] });
    expect(signal).toMatchObject({ kind: 'refused-out', said: expect.stringMatching(/^the sandbox of run run:1 \(executor\) was refused 10 times by the egress proxy: .*10\.0\.0\.2:8443/) as unknown });
  });

  it('a revoke the proxy refuses for good is not tried again, and leaves the proxy\'s config with the next change once the proxy answers again', async () => {
    const db = await testDatabase();
    const access = new ClusterAccess({ clusters: db.infrastructure, here: { koalaMachineId: 'home', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-egress-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: k3s.account });
    const egress = new EgressService({ store: db.infrastructure, proxy: new EgressProxyService({ kube: access, secret: 'egress-test-secret' }), again: () => reopening(200), log: () => undefined });
    const asked = (id: string, host: string) => db.infrastructure.saveEgressRequest({ id, ownerId: 'owner', agentSlug: 'executor', host, why: 'docs', status: 'requested', createdAt: 'x', updatedAt: 'x' });
    await asked('r1', 'example.com');
    const held = async (): Promise<string> => admin('exec', '-n', PROXY_NAMESPACE, 'deploy/egress-proxy', '-c', 'squid', '--', 'cat', '/etc/squid/grants/acls.conf');

    const allowed = await egress.allow('owner', 'r1');
    expect(allowed.ok).toBe(true);
    expect(await held()).toContain('example.com');

    const noExec = resolve(import.meta.dirname, '../testing/egress-no-exec.yaml');
    await admin('delete', 'clusterrolebinding', 'koala');
    await admin('apply', '-f', noExec);

    const revoked = await egress.revoke('owner', allowed.ok ? allowed.grant!.id : '');
    expect(revoked).toMatchObject({ ok: false, status: 502 });
    expect(await egress.keepSynced()).toBe(false);
    expect(egress.proxyBehindSince()).toMatchObject({ reason: expect.stringMatching(/forbidden/i) as unknown, refused: true });
    expect(await held()).toContain('example.com');

    await admin('delete', '-f', noExec);
    await admin('create', 'clusterrolebinding', 'koala', '--clusterrole=cluster-admin', '--serviceaccount=default:koala');

    await asked('r2', 'example.org');
    expect(await egress.allow('owner', 'r2')).toMatchObject({ ok: true });
    expect(egress.proxyBehindSince()).toBeUndefined();
    const now = await held();
    expect(now).toContain('example.org');
    expect(now).not.toContain('example.com');
  });

  it('a squid that has not begun accepting is not ready, and a grant written meanwhile waits for squid, leaving it running with the grant in force', async () => {
    const db = await testDatabase();
    const access = new ClusterAccess({ clusters: db.infrastructure, here: { koalaMachineId: 'home', root: false }, folder: mkdtempSync(join(tmpdir(), 'koala-egress-')), processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, serviceAccount: k3s.account });
    const egress = new EgressService({ store: db.infrastructure, proxy: new EgressProxyService({ kube: access, secret: 'egress-test-secret' }), log: () => undefined });
    await admin('patch', 'deployment', 'egress-proxy', '-n', PROXY_NAMESPACE, '--type', 'json', '-p', JSON.stringify([
      { op: 'replace', path: '/spec/strategy', value: { type: 'Recreate' } },
      { op: 'replace', path: '/spec/template/spec/containers/0/command', value: ['sh', '-c', 'mkfifo /tmp/held && read go < /tmp/held && chmod o+w /dev/stdout && exec squid -N -d 1 -f /etc/squid/squid.conf'] },
    ]));
    type Pod = { metadata?: { deletionTimestamp?: string }; status?: { conditions?: { type: string; status: string }[]; containerStatuses?: { name: string; state?: Record<string, unknown> }[] } };
    const held = await untilListed(k3s.cluster, 'the held squid to be running', [{ kind: 'Pod', path: `/api/v1/namespaces/${PROXY_NAMESPACE}/pods` }], (listed) => {
      const pods = listed.items as Pod[];
      const running = pods.length === 1 && pods.every((pod) => !pod.metadata?.deletionTimestamp && pod.status?.containerStatuses?.some((status) => status.name === 'squid' && status.state !== undefined && 'running' in status.state));
      return running ? { done: pods[0] } : { waiting: 'the held squid is not running alone yet' };
    }, k3s.ending);
    expect(held?.status?.conditions?.find((condition) => condition.type === 'Ready')?.status).toBe('False');
    await db.infrastructure.saveEgressRequest({ id: 'r3', ownerId: 'owner', agentSlug: 'executor', host: 'example.net', why: 'docs', status: 'requested', createdAt: 'x', updatedAt: 'x' });

    const allowing = egress.allow('owner', 'r3');
    await admin('exec', '-n', PROXY_NAMESPACE, 'deploy/egress-proxy', '-c', 'squid', '--', 'sh', '-c', 'until grep -q example.net /etc/squid/grants/acls.conf; do sleep 0.1; done; echo go > /tmp/held');

    expect(await allowing).toMatchObject({ ok: true });
    await untilRolledOut(k3s.cluster, PROXY_NAMESPACE, 'deployment/egress-proxy', k3s.ending);
    const squid = JSON.parse(await admin('get', 'pods', '-n', PROXY_NAMESPACE, '-l', 'app=egress-proxy', '-o', 'json')) as { items: { status: { containerStatuses: { name: string; restartCount: number; state: Record<string, unknown> }[] } }[] };
    expect(squid.items.map((pod) => pod.status.containerStatuses.map(({ name, restartCount, state }) => ({ name, restartCount, running: 'running' in state })))).toEqual([[{ name: 'squid', restartCount: 0, running: true }]]);
    expect(await admin('exec', '-n', PROXY_NAMESPACE, 'deploy/egress-proxy', '-c', 'squid', '--', 'cat', '/etc/squid/grants/acls.conf')).toContain('example.net');
  });
});
