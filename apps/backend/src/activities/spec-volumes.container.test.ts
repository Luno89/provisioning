import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type DeploymentMetadata } from '../platform/index.js';
import { startedMachine, type Reach } from '../infrastructure/index.js';
import { NAVIDROME_SPEC } from '../infrastructure/lib/app-spec.js';
import { keptCharts } from '../infrastructure/testing/kept-charts.js';
import { privateCluster } from '../infrastructure/testing/private-cluster.js';
import { MONITORING_CHARTS } from '../monitoring/index.js';
import { realClusterSteps } from './testing/real-cluster-steps.js';
import { applyChartCrds } from './chart-crds.js';
import { DestroyAppActivity } from './DestroyAppActivity.js';
import { SyncConfigActivity, type SyncConfigArgs } from './SyncConfigActivity.js';
import { untilRolledOut } from './watched-apply.js';

const k3s = await privateCluster(import.meta.filename);
const charts = await keptCharts();
const { access, steps } = realClusterSteps(k3s, 'Navidrome', charts.url);
const DESK: Reach = startedMachine('machine-desk', k3s.admin);
const NAMESPACE = 'music-7a8b9c';
const RECORD: DeploymentMetadata = {
  id: 'music', name: 'music', namespace: NAMESPACE, deploymentId: 'music7a8b', clusterId: DESK.clusterId, ownerId: 'ann',
  strategy: 'native', appType: 'navidrome', status: 'running',
};
const LOG = path.join(mkdtempSync(path.join(tmpdir(), 'koala-spec-volumes-log-')), 'music.log');
const app = { name: 'music', namespace: NAMESPACE, deploymentId: RECORD.deploymentId!, deploymentRecordId: RECORD.id, clusterId: DESK.clusterId, clusterName: 'desk', strategy: 'native', appType: 'navidrome', logFile: LOG, reach: DESK };
const applied = (storage: Record<string, string>) => SyncConfigActivity({ ...app, storage } as SyncConfigArgs, steps);
const grown = (asked: Record<string, string>) => SyncConfigActivity({ ...app, storage: asked, growing: asked } as SyncConfigArgs, steps);
const watched = { what: 'Navidrome', reach: DESK, namespaces: [NAMESPACE] };
const held = async () => (await access.kubectl(DESK, ['get', 'pvc', 'navidrome-data-pvc', '-n', NAMESPACE, '-o', 'jsonpath={.spec.resources.requests.storage}'])).trim();
const kept = async () => (await access.kubectl(DESK, ['exec', '-n', NAMESPACE, 'deployment/navidrome', '--', 'cat', '/data/koala-kept'])).trim();

beforeAll(async () => {
  const db = createDatabase(steps.database);
  await db.init();
  await db.infrastructure.saveAppSpec({ id: 'navidrome', spec: NAVIDROME_SPEC, builtIn: true, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' });
  await db.infrastructure.saveDeploymentInfo(RECORD);
  await db.close();
  await applyChartCrds(access, DESK, MONITORING_CHARTS.stack, MONITORING_CHARTS.repo);
  await applied({});
  await untilRolledOut(steps, watched);
  await access.kubectl(DESK, ['exec', '-n', NAMESPACE, 'deployment/navidrome', '--', 'sh', '-c', 'echo made-before-the-resize > /data/koala-kept']);
});

afterAll(async () => {
  try {
    await DestroyAppActivity(app, steps);
  } finally {
    await charts.close();
    await k3s.stop();
  }
});

describe('a Navidrome deployed from its spec on a real k3s, resized', () => {
  it('keeps its disk at the size its spec gives', async () => {
    expect(await held()).toBe('2Gi');
  });

  it('is applied again for a change that asks for no size, on a machine holding another size than its record says, without touching its disk or what the app wrote there', async () => {
    await applied({ '/data': '5Gi' });
    await untilRolledOut(steps, watched);
    expect(await held()).toBe('2Gi');
    expect(await kept()).toBe('made-before-the-resize');
  });

  it('is refused, saying why, when the machine keeps its disk on no storage class that lets a volume grow, and its disk and data are left as they were', async () => {
    await expect(grown({ '/data': '3Gi' })).rejects.toThrow('/data of music stays 2Gi: desk keeps it on no storage class, and only a storage class that lets a volume grow can grow it');
    expect(await held()).toBe('2Gi');
    expect(await kept()).toBe('made-before-the-resize');
  });

  it('is refused when asked to shrink what the machine holds', async () => {
    await expect(grown({ '/data': '1Gi' })).rejects.toThrow('/data of music holds 2Gi on desk, and a volume can only grow: give 2Gi or more');
    expect(await held()).toBe('2Gi');
  });

  it('is refused while the machine holds a disk an earlier Koala made for it, which applying it would delete', async () => {
    await access.apply(DESK, JSON.stringify({ apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: 'navidrome-music-pvc', namespace: NAMESPACE }, spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } } }));
    await expect(applied({})).rejects.toThrow('music keeps navidrome-music-pvc on desk, which its spec no longer makes');
    expect(await kept()).toBe('made-before-the-resize');
  });
});
