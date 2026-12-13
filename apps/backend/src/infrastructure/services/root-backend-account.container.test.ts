import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KUBE_TOOLS, type Listed } from '@koala/provision';
import type { Judge } from '@koala/engine-core/until';
import { nodeProcesses, nodeStreams } from '../../platform/index.js';
import { privateCluster, type PrivateCluster } from '../testing/private-cluster.js';
import { untilListed } from '../testing/rolled-out.js';
import { ClusterAccess, rootClusterAnswers } from './ClusterAccess.js';

const ACCOUNT = resolve(import.meta.dirname, '../../../../../k8s/root-backend/account.yaml');

let k3s: PrivateCluster;
let backend: ClusterAccess;

const tokenOf: Judge<Listed, string> = (listed) => {
  const data = listed.items.find((item) => item.metadata?.name === 'koala-backend-token')?.data as { token?: string } | undefined;
  return data?.token ? { done: Buffer.from(data.token, 'base64').toString('utf8') } : { waiting: 'the koala-backend account has no token yet' };
};

const backendKubeconfig = (admin: string, token: string): string => {
  const server = /server: (\S+)/.exec(admin)![1]!;
  const ca = /certificate-authority-data: (\S+)/.exec(admin)![1]!;
  return `apiVersion: v1
kind: Config
clusters:
  - name: root
    cluster:
      server: ${server}
      certificate-authority-data: ${ca}
users:
  - name: koala-backend
    user:
      token: ${token}
contexts:
  - name: koala-backend
    context:
      cluster: root
      user: koala-backend
current-context: koala-backend
`;
};

beforeAll(async () => {
  k3s = await privateCluster(import.meta.filename);
  await k3s.kubectl(['apply', '-f', ACCOUNT]);
  const token = await untilListed(k3s.cluster, 'the koala-backend account\'s token', [{ kind: 'Secret', path: '/api/v1/namespaces/kube-system/secrets' }], tokenOf, k3s.ending);
  const folder = mkdtempSync(join(tmpdir(), 'koala-root-backend-'));
  const kubeconfig = join(folder, 'backend-kubeconfig');
  writeFileSync(kubeconfig, backendKubeconfig(k3s.admin, token), { mode: 0o600 });
  backend = new ClusterAccess({ here: { root: true }, folder, processes: nodeProcesses, streams: nodeStreams, tools: KUBE_TOOLS, rootKubeconfig: kubeconfig });
});

afterAll(async () => { await k3s?.stop(); });

describe('the account root\'s backend reaches its own cluster as', () => {
  it('lets root\'s readiness list its node ports, so root says it is ready once they take connections', async () => {
    await expect(rootClusterAnswers(backend, async () => undefined)()).resolves.toBeUndefined();
  });

  it('still keeps the cluster\'s secrets from root\'s backend', async () => {
    await expect(backend.kubectl(backend.own(), ['get', 'secrets', '-n', 'kube-system'])).rejects.toThrow(/forbidden/);
  });
});
