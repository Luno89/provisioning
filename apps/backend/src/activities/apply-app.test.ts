import { expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { scriptedRollout } from '@koala/provision/testing';
import { markerFromRouteBefore, type ClusterAccess, type InfrastructureService, type Reach } from '../infrastructure/index.js';
import { applyApp } from './apply-app.js';

const DESK: Reach = { clusterId: 'machine-desk', kind: 'machine', kubeconfig: 'apiVersion: v1' };

const labelsOf = (marker: string | undefined): string[] =>
  Object.entries((JSON.parse(marker!) as { metadata: { labels?: Record<string, string> } }).metadata.labels ?? {}).map(([name, value]) => `${name}=${value}`);

const routeBefore = (labels: Record<string, string>): string => JSON.stringify({
  metadata: { labels },
  spec: { rules: [{ http: { paths: [{ backend: { service: { name: 'blog', port: { number: 80 } } } }] } }] },
});

it('lets the name Koala wrote for an app\'s Service at an upgrade go before the app\'s own stack makes it, and never one the stack or a release made', async () => {
  const access = mock<ClusterAccess>();
  const infra = mock<InfrastructureService>();
  const done: string[] = [];
  access.chartCluster.mockReturnValue({ ...scriptedRollout([[{ items: [] }]]), helm: async () => '' });
  access.kubectl.mockImplementation(async (target, args) => { expect(target).toBe(DESK); done.push(args.join(' ')); return ''; });
  infra.deploy.mockImplementation(async (stack) => { done.push(`apply ${stack}`); return { stdout: '', logFile: '' }; });
  await applyApp({ access, infra }, 'app-desk-d1', { env: {} }, { what: 'blog', reach: DESK, namespace: 'blog-1a2b3c' });
  expect(done).toEqual(['delete configmap -n blog-1a2b3c -l koala.dev/web-named-from=route-before --ignore-not-found', 'apply app-desk-d1']);
  expect(labelsOf(markerFromRouteBefore(routeBefore({}), 'blog-1a2b3c', false))).toEqual(['koala.dev/web-named-from=route-before']);
  expect(labelsOf(markerFromRouteBefore(routeBefore({ 'app.kubernetes.io/managed-by': 'Helm' }), 'blog-1a2b3c', true))).toEqual(['app.kubernetes.io/managed-by=Helm']);
});
