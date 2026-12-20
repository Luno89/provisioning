import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reopening } from '@koala/engine-core/reopening';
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
      { op: 'replace', path: '/spec/template/spec/containers/0/command', value: ['sh', '-c', 'mkfifo /tmp/held && read go < /tmp/held && exec squid -N -d 1 -f /etc/squid/squid.conf'] },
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
