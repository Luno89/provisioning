import { beforeEach, describe, expect, it } from 'vitest';
import { decryptValue } from '../../platform/lib/crypto.js';
import type { Database } from '../../platform/lib/db-interface.js';
import type { DeploymentMetadata } from '../../platform/lib/types.js';
import { MACHINE_CLUSTER_CHANGED } from '@koala/engine-core/machine-join';
import { MachineClusters } from '../services/MachineClusters.js';

export function machineClustersBehaviour(make: () => Promise<Database>): void {
  const KEY = 'machine-clusters-key';
  const DESK = { id: 'desk', ownerId: 'bo', name: 'desk', meshIp: '100.64.0.7' };
  const app = (id: string, clusterId = 'machine-desk'): DeploymentMetadata => ({ id, name: id, clusterId, ownerId: 'bo', strategy: 'native', status: 'running' });

  let db: Database;
  let clusters: MachineClusters;
  let told: string[];

  beforeEach(async () => {
    db = await make();
    told = [];
    clusters = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: KEY, io: { to: (room) => ({ emit: (event) => told.push(`${room} ${event}`) }) }, now: () => new Date('2026-11-05T12:00:00Z') });
  });

  const stored = async () => (await db.infrastructure.getClusters()).find((cluster) => cluster.id === 'machine-desk');

  describe('a machine\'s own cluster', () => {
    it('is recorded, stopped, the first time the machine says it has k3s, and only once', async () => {
      await clusters.reported(DESK, 'stopped');
      await clusters.reported(DESK, 'running');
      expect(await stored()).toMatchObject({ id: 'machine-desk', name: 'desk', status: 'stopped', machineId: 'desk', ownerId: 'bo', meshIp: '100.64.0.7' });
      expect(await stored()).not.toHaveProperty('provider');
      expect((await db.infrastructure.getClusters()).filter((cluster) => cluster.machineId === 'desk')).toHaveLength(1);
    });

    it('keeps the GPUs the machine reports and the problems it had reading them, made or already there, and leaves them when a report says nothing of GPUs', async () => {
      const rtx = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true };
      await clusters.reported(DESK, 'stopped', { gpus: [rtx], problems: [], withoutDriver: [] });
      expect(await stored()).toMatchObject({ gpus: [rtx], gpuProblems: [] });
      await clusters.reported(DESK, 'running', { gpus: [], problems: ['nvidia-smi is installed but does not answer'], withoutDriver: [] });
      expect(await stored()).toMatchObject({ gpus: [], gpuProblems: ['nvidia-smi is installed but does not answer'] });
      await clusters.reported(DESK, 'running');
      expect(await stored()).toMatchObject({ gpus: [], gpuProblems: ['nvidia-smi is installed but does not answer'] });
    });

    it('keeps the cores and memory the machine reports, with the GPUs pods can be given there, and leaves them when a report says nothing of them', async () => {
      const rtx = { vendor: 'nvidia' as const, model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, count: 2, runtime: true };
      await clusters.reported(DESK, 'stopped', { gpus: [rtx], problems: [], withoutDriver: [] }, { cpuCores: 16, memoryMiB: 65536 });
      expect((await stored())?.capacity).toEqual({ cpuCores: 16, ramGb: 64, gpuCount: 2, gpuVendor: 'nvidia' });
      await clusters.reported(DESK, 'running', { gpus: [{ ...rtx, runtime: false }], problems: [], withoutDriver: [] }, { cpuCores: 16, memoryMiB: 65536 });
      expect((await stored())?.capacity).toEqual({ cpuCores: 16, ramGb: 64 });
      await clusters.reported(DESK, 'running');
      expect((await stored())?.capacity).toEqual({ cpuCores: 16, ramGb: 64 });
    });

    it('keeps the model cache owner uid and gid the machine reports, and leaves them when a later report omits them', async () => {
      await clusters.reported(DESK, 'stopped', undefined, undefined, { uid: 1000, gid: 1001 });
      expect((await stored())?.cacheOwner).toEqual({ uid: 1000, gid: 1001 });
      await clusters.reported(DESK, 'running');
      expect((await stored())?.cacheOwner).toEqual({ uid: 1000, gid: 1001 });
      await clusters.reported(DESK, 'running', undefined, undefined, { uid: 1002, gid: 1002 });
      expect((await stored())?.cacheOwner).toEqual({ uid: 1002, gid: 1002 });
    });

    it('is not recorded for a machine without k3s, and goes when k3s does, unless apps are still on it', async () => {
      await clusters.reported(DESK, 'absent');
      expect(await stored()).toBeUndefined();
      await clusters.reported(DESK, 'stopped');
      await db.infrastructure.saveDeployment(app('shop'));
      await clusters.reported(DESK, 'absent');
      expect(await stored()).toBeDefined();
      await db.infrastructure.deleteDeployment('shop');
      await clusters.reported(DESK, 'absent');
      expect(await stored()).toBeUndefined();
    });

    it('keeps the kubeconfig the machine handed over sealed once it started, and is marked stopped when it stops', async () => {
      await clusters.reported(DESK, 'stopped');
      await clusters.started('machine-desk', { state: 'running', meshIp: '100.64.0.8', kubeconfig: 'server: https://100.64.0.8:6443' });
      const started = (await stored())!;
      expect(started).toMatchObject({ status: 'healthy', meshIp: '100.64.0.8', lastSyncedAt: '2026-11-05T12:00:00.000Z' });
      expect(JSON.stringify(started)).not.toContain('server: https');
      expect(decryptValue(started.kubeconfigEnc!, KEY)).toBe('server: https://100.64.0.8:6443');
      await clusters.stopped('machine-desk');
      expect((await stored())?.status).toBe('stopped');
    });

    it('takes the time from the clock when it is given none, for its record and for an app gone from it', async () => {
      const unclocked = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: KEY, io: { to: () => ({ emit: () => true }) } });
      const before = Date.now();
      await unclocked.reported(DESK, 'stopped');
      await unclocked.started('machine-desk', { state: 'running', meshIp: DESK.meshIp, kubeconfig: 'k' });
      const record = (await stored())!;
      expect(Date.parse(record.createdAt!)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(record.lastSyncedAt!)).toBeGreaterThanOrEqual(before);
      await db.infrastructure.saveDeployment(app('shop'));
      await unclocked.gone('shop');
      const shop = (await db.infrastructure.getDeployments()).find((deployment) => deployment.id === 'shop');
      expect(Date.parse(shop!.goneFromCluster!)).toBeGreaterThanOrEqual(before);
    });

    it('refuses a start of a cluster it does not know or one that did not come up', async () => {
      await expect(clusters.started('machine-nobody', { state: 'running', meshIp: 'x', kubeconfig: 'y' })).rejects.toThrow('machine-nobody is not a machine\'s cluster this Koala knows');
      await clusters.reported(DESK, 'stopped');
      await expect(clusters.started('machine-desk', { state: 'absent' })).rejects.toThrow('desk\'s cluster answered absent when it was started');
    });

    it('is idle once every app on it is gone from it, whichever was removed last', async () => {
      await db.infrastructure.saveDeployment(app('shop'));
      await db.infrastructure.saveDeployment(app('blog'));
      await db.infrastructure.saveDeployment(app('elsewhere', 'other-cluster'));
      expect(await clusters.idle('machine-desk')).toBe(false);
      await clusters.gone('shop');
      expect(await clusters.idle('machine-desk')).toBe(false);
      await clusters.gone('blog');
      expect(await clusters.idle('machine-desk')).toBe(true);
      expect((await db.infrastructure.getDeployments()).find((deployment) => deployment.id === 'shop')).toMatchObject({ goneFromCluster: '2026-11-05T12:00:00.000Z' });
    });

    it('is offline once its machine disconnects, telling its owner, and is back as the machine reports it: healthy with the kubeconfig it handed over, else stopped', async () => {
      await clusters.reported(DESK, 'stopped');
      await clusters.started('machine-desk', { state: 'running', meshIp: DESK.meshIp, kubeconfig: 'k' });
      await clusters.offline(DESK.id, () => false);
      expect((await stored())?.status).toBe('offline');
      expect(told).toEqual([`user:bo ${MACHINE_CLUSTER_CHANGED}`]);
      await clusters.reported(DESK, 'running');
      expect((await stored())?.status).toBe('healthy');
      expect(told).toEqual([`user:bo ${MACHINE_CLUSTER_CHANGED}`, `user:bo ${MACHINE_CLUSTER_CHANGED}`]);
      await clusters.offline(DESK.id, () => false);
      await clusters.reported(DESK, 'stopped');
      expect((await stored())?.status).toBe('stopped');
    });

    it('comes back stopped when its machine says k3s runs but never handed Koala a way to reach it', async () => {
      await clusters.reported(DESK, 'stopped');
      await clusters.offline(DESK.id, () => false);
      await clusters.reported(DESK, 'running');
      expect((await stored())?.status).toBe('stopped');
    });

    it('stays as it is when its machine connected again before its old connection\'s end was heard, and for a machine with no cluster', async () => {
      await clusters.reported(DESK, 'stopped');
      await clusters.offline(DESK.id, () => true);
      await clusters.offline('nas', () => false);
      expect((await stored())?.status).toBe('stopped');
      expect(told).toEqual([]);
    });

    it('is offline when Koala starts while its machine is not connected, and left alone when it is', async () => {
      await clusters.reported(DESK, 'stopped');
      await clusters.reported({ ...DESK, id: 'nas', name: 'nas' }, 'stopped');
      await clusters.noneConnected((deviceId) => deviceId === 'nas');
      expect((await stored())?.status).toBe('offline');
      expect((await db.infrastructure.getClusters()).find((cluster) => cluster.id === 'machine-nas')?.status).toBe('stopped');
      expect(told).toEqual([`user:bo ${MACHINE_CLUSTER_CHANGED}`]);
    });

    it('is never idle while Koala runs on it, apps or none', async () => {
      const holding = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: KEY, io: { to: () => ({ emit: () => true }) }, koalaMachineId: 'desk' });
      expect(await holding.idle('machine-desk')).toBe(false);
      expect(await holding.idle('machine-nas')).toBe(true);
    });

    it('is forgotten with its apps\' records when the machine is removed, leaving other clusters\' apps, telling their owner once, and a model of it is nobody\'s default any more', async () => {
      await clusters.reported(DESK, 'stopped');
      await db.infrastructure.saveDeployment(app('shop'));
      await db.infrastructure.saveDeployment(app('elsewhere', 'other-cluster'));
      await db.accounts.saveUser({ id: 'bo', email: 'bo@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-11-01T00:00:00Z', defaultModelId: 'shop' });
      await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com', twoFactorEnabled: false, emailVerified: true, createdAt: '2026-11-01T00:00:00Z', defaultModelId: 'elsewhere' });
      await clusters.forget(DESK);
      expect(await stored()).toBeUndefined();
      expect((await db.infrastructure.getDeployments()).map((deployment) => deployment.id)).toEqual(['elsewhere']);
      expect((await db.accounts.getUserById('bo'))?.defaultModelId).toBeUndefined();
      expect((await db.accounts.getUserById('cy'))?.defaultModelId).toBe('elsewhere');
      expect(told).toEqual(['user:bo deployment-updated']);
      await clusters.forget(DESK);
      expect(told).toEqual(['user:bo deployment-updated']);
    });
  });
}
