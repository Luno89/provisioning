import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDeviceActivities } from '../../../local-agent/src/engine-worker.js';
import { IdleGate } from '../../../local-agent/src/idle-gate.js';
import { K3S_KUBECONFIG, K3S_MARKER, runMachineCluster, type ClusterHost } from '../../../local-agent/src/machine-cluster.js';
import { bundled, temporalTestEnvironment, newWorld, type TestWorld } from './testing/temporal-test-env.js';
import { emptiedEachTime } from '../platform/lib/test-database.js';
import type { MongoDB } from '../platform/lib/mongo-db.js';
import { decryptValue } from '../platform/lib/crypto.js';
import { startedFor } from '../platform/lib/workflow-owner.js';
import type { DeploymentMetadata } from '../platform/lib/types.js';
import { createStreamActivities, type StreamServices } from '../engine-host/temporal/activities.js';
import { DEFAULT_STREAM_TASK_QUEUE, deviceQueue } from '../engine-host/temporal/contracts.js';
import { MachineClusters } from '../machines/services/MachineClusters.js';
import type { DeployAppArgs } from '../activities/DeployAppActivity.js';
import type { DestroyAppArgs } from '../activities/DestroyAppActivity.js';
import type { executeDeployAppWorkflow } from './AppDeployWorkflow.js';
import type { executeDestroyAppWorkflow } from './DestroyAppWorkflow.js';
import type { ProvisionPieceWorkflow } from './ProvisionPieceWorkflow.js';
import type { ProvisionPieceRun } from '../activities/ProvisionPieceActivity.js';
import type { ProvisionTarget } from '@koala/engine-core/koala-install';
import type { ProvisionPieceInput } from '../infrastructure/index.js';
import { provisionPieceStart } from './provision-piece.js';
import { testWorker } from './testing/test-worker.js';
import { createMachineRemovedActivity } from '../activities/DeleteProjectActivities.js';
import { QUEUES } from '../platform/lib/work-places.js';
import { machineSignInKey } from '../instances/testing/registration-code.js';
import type { TestTemporal } from '@koala/engine-core/testing/temporal';

const KEY = 'machine-cluster-workflow-key';
const QUEUE = 'machine-cluster-workflow-test';
const DESK = { id: 'desk', ownerId: 'bo', name: 'desk', meshIp: '100.64.0.7' };
const fresh = await emptiedEachTime();

class DeskHost implements ClusterHost {
  readonly platform = 'linux';
  active = false;
  startedAt = 0;
  wantedNow = false;
  clock = Date.parse('2026-11-05T12:00:00Z');
  busyWhileStarting: string[] = [];
  constructor(private readonly gate: IdleGate) {}
  async list(): Promise<string[]> { return []; }
  async run(file: string, args: string[]): Promise<string> {
    const line = [file, ...args].join(' ');
    if (line === 'sudo -n systemctl start k3s') {
      this.busyWhileStarting = this.gate.busyWith();
      this.active = true;
      this.startedAt = this.clock;
      return '';
    }
    if (line === 'sudo -n systemctl stop k3s') { this.active = false; return ''; }
    if (line.startsWith('sudo -n ') && line.endsWith('k3s-killall.sh')) return '';
    if (line === 'systemctl show k3s --property=ActiveState --value') return this.active ? 'active\n' : 'inactive\n';
    if (line.includes(' get nodes ') || line.includes(' get pod ')) return this.active ? `True ${new Date(this.startedAt + 5_000).toISOString()}` : '';
    throw new Error(`the desk was asked to run what a machine's cluster never runs: ${line}`);
  }
  async follow(file: string, args: string[]): Promise<never> { throw new Error(`the desk was asked to follow what a machine's cluster never follows: ${[file, ...args].join(' ')}`); }
  async exists(path: string): Promise<boolean> { return path === K3S_MARKER; }
  async read(path: string): Promise<string> {
    if (path !== K3S_KUBECONFIG) throw new Error(`the desk has no ${path}`);
    return 'clusters:\n- cluster:\n    server: https://127.0.0.1:6443\n';
  }
  async wanted(running: boolean): Promise<void> { this.wantedNow = running; }
  async isWanted(): Promise<boolean> { return this.wantedNow; }
  async holdKoala(): Promise<void> { throw new Error('no Koala is put on the desk here'); }
  async holdsKoala(): Promise<boolean> { return false; }
  async heldKoala(): Promise<undefined> { return undefined; }
  async letKoalaGo(): Promise<void> { throw new Error('no Koala is put on the desk here'); }
  async meshIp(): Promise<string | undefined> { return DESK.meshIp; }
  now(): number { return this.clock; }
  async pause(): Promise<void> { this.clock += 2_000; }
}

let env: TestTemporal;
let db: MongoDB;
let gate: IdleGate;
let host: DeskHost;
let clusters: MachineClusters;
let rootDir: string;
const handed: Array<{ activity: string; kubeconfig: string | undefined }> = [];

const app = (id: string): DeploymentMetadata => ({ id, name: id, clusterId: 'machine-desk', ownerId: 'bo', strategy: 'native', status: 'running' });

beforeAll(async () => { env = await temporalTestEnvironment(); rootDir = mkdtempSync(join(tmpdir(), 'machine-cluster-wf-')); });

let world: TestWorld;

beforeEach(async () => {
  world = await newWorld(env);
});
afterAll(async () => { await env?.teardown(); rmSync(rootDir, { recursive: true, force: true }); });

beforeEach(async () => {
  db = await fresh();
  gate = new IdleGate();
  host = new DeskHost(gate);
  clusters = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: KEY, io: { to: () => ({ emit: () => true }) } });
  handed.length = 0;
  await clusters.reported(DESK, 'stopped');
  await db.machines.saveLocalAgentDevice({ ...DESK, rootDir: '/home/bo/koala', createdAt: new Date().toISOString(), signIn: machineSignInKey() });
  watched = new Promise<void>((done) => { removalWatched = done; });
});

let watched: Promise<void>;
let removalWatched: () => void = () => undefined;

async function offline<T>(work: (connect: <R>(then: () => Promise<R>) => Promise<R>) => Promise<T>): Promise<T> {
  const namespace = world.namespace;
  const services: StreamServices = { registry: {} as never, endpoints: {} as never, bus: {} as never, machineClusters: clusters };
  const removal = createMachineRemovedActivity((deviceId, stop) => db.machines.untilDeviceGone(deviceId, stop));
  const workflows = await testWorker(env, {
    namespace, taskQueue: QUEUE,
    workflowBundle: await bundled(resolve(__dirname, 'index.ts')),
    activities: {
      DeployAppActivity: async (args: DeployAppArgs) => { handed.push({ activity: 'deploy', kubeconfig: args.reach?.kind === 'machine' ? args.reach.kubeconfig : undefined }); return { status: 'deployed', msg: 'deployed', displayUrl: '' }; },
      CheckWorkloadActivity: async (args: DeployAppArgs) => { handed.push({ activity: 'check', kubeconfig: args.reach?.kind === 'machine' ? args.reach.kubeconfig : undefined }); return { health: 'healthy', reason: '' }; },
      ProvisionPieceActivity: async (run: ProvisionPieceRun) => { handed.push({ activity: 'piece', kubeconfig: run.kubeconfig }); },
    },
  });
  const stream = await testWorker(env, { namespace, taskQueue: DEFAULT_STREAM_TASK_QUEUE, activities: createStreamActivities(services) });
  const cluster = await testWorker(env, {
    namespace, taskQueue: QUEUES.cluster,
    activities: { AwaitMachineRemovedActivity: (args: { deviceId: string }) => { removalWatched(); return removal.AwaitMachineRemovedActivity(args); } },
  });
  const connect = async <R>(then: () => Promise<R>): Promise<R> => {
    const device = await testWorker(env, {
      namespace, taskQueue: deviceQueue(DESK.id),
      activities: createDeviceActivities({ rootDir, deviceId: DESK.id, gate, cluster: (op) => runMachineCluster(host, op) }),
    });
    return device.runUntil(then);
  };
  return workflows.runUntil(() => stream.runUntil(() => cluster.runUntil(() => work(connect))));
}

async function working<T>(work: () => Promise<T>): Promise<T> {
  const namespace = world.namespace;
  const services: StreamServices = { registry: {} as never, endpoints: {} as never, bus: {} as never, machineClusters: clusters };
  const workflows = await testWorker(env, {
    namespace, taskQueue: QUEUE,
    workflowBundle: await bundled(resolve(__dirname, 'index.ts')),
    activities: {
      DeployAppActivity: async (args: DeployAppArgs) => { handed.push({ activity: 'deploy', kubeconfig: args.reach?.kind === 'machine' ? args.reach.kubeconfig : undefined }); return { status: 'deployed', msg: 'deployed', displayUrl: '' }; },
      CheckWorkloadActivity: async (args: DeployAppArgs) => { handed.push({ activity: 'check', kubeconfig: args.reach?.kind === 'machine' ? args.reach.kubeconfig : undefined }); return { health: 'healthy', reason: '' }; },
      DestroyAppActivity: async (args: DestroyAppArgs) => { handed.push({ activity: 'destroy', kubeconfig: args.reach?.kind === 'machine' ? args.reach.kubeconfig : undefined }); return { status: 'destroyed', msg: 'destroyed' }; },
      ProvisionPieceActivity: async (run: ProvisionPieceRun) => { handed.push({ activity: 'piece', kubeconfig: run.kubeconfig }); },
    },
  });
  const stream = await testWorker(env, {
    namespace, taskQueue: DEFAULT_STREAM_TASK_QUEUE,
    activities: createStreamActivities(services),
  });
  const device = await testWorker(env, {
    namespace, taskQueue: deviceQueue(DESK.id),
    activities: createDeviceActivities({ rootDir, deviceId: DESK.id, gate, cluster: (op) => runMachineCluster(host, op) }),
  });
  return workflows.runUntil(() => stream.runUntil(() => device.runUntil(work)));
}

const stored = async () => (await db.infrastructure.getClusters()).find((cluster) => cluster.id === 'machine-desk')!;
const ONE_MESH = 'clusters:\n- cluster:\n    server: https://100.64.0.7:6443\n';

const deploy = (name: string) => world.client.workflow.execute<typeof executeDeployAppWorkflow>('executeDeployAppWorkflow', {
  taskQueue: QUEUE, workflowId: `deploy-${name}-${Math.random().toString(36).slice(2, 8)}`, ...startedFor('bo'),
  args: [{ name, clusterId: 'machine-desk', clusterName: 'desk', provider: 'machine', strategy: 'native', appType: 'nginx', machine: { deviceId: DESK.id, name: DESK.name } } as unknown as DeployAppArgs],
});

const destroy = (name: string) => world.client.workflow.execute<typeof executeDestroyAppWorkflow>('executeDestroyAppWorkflow', {
  taskQueue: QUEUE, workflowId: `destroy-${name}-${Math.random().toString(36).slice(2, 8)}`, ...startedFor('bo'),
  args: [{ name, deploymentId: name, clusterId: 'machine-desk', clusterName: 'desk', provider: 'machine', strategy: 'native', appType: 'nginx', logFile: join(rootDir, 'destroy.log'), machine: { deviceId: DESK.id, leaving: name } } as unknown as DestroyAppArgs],
});

describe('a machine\'s own cluster under the deploy and destroy workflows', () => {
  it('a deploy starts k3s on the machine while it holds the machine busy, records it running with its kubeconfig sealed, and hands that kubeconfig to every cluster step', async () => {
    const outcome = await working(() => deploy('books'));
    expect(outcome).toMatchObject({ status: 'deployed', workload: 'healthy' });
    expect(host.active).toBe(true);
    expect(host.wantedNow).toBe(true);
    expect(host.busyWhileStarting).toEqual(['starting its cluster']);
    expect(gate.idle).toBe(true);
    const record = await stored();
    expect(record).toMatchObject({ status: 'healthy', meshIp: DESK.meshIp });
    expect(decryptValue(record.kubeconfigEnc!, KEY)).toBe(ONE_MESH);
    expect(handed).toEqual([{ activity: 'deploy', kubeconfig: ONE_MESH }, { activity: 'check', kubeconfig: ONE_MESH }]);
  });

  it('destroying the last app on it starts it to remove the app, then stops k3s and records it stopped', async () => {
    await db.infrastructure.saveDeployment(app('books'));
    await working(() => destroy('books'));
    expect(handed).toEqual([{ activity: 'destroy', kubeconfig: ONE_MESH }]);
    expect(host.active).toBe(false);
    expect(host.wantedNow).toBe(false);
    expect((await stored()).status).toBe('stopped');
  });

  it('destroying one app while another is still on it leaves k3s running', async () => {
    await db.infrastructure.saveDeployment(app('books'));
    await db.infrastructure.saveDeployment(app('notes'));
    await working(() => destroy('books'));
    expect(host.active).toBe(true);
    expect((await stored()).status).toBe('healthy');
  });

  it('destroying its last two apps at once stops k3s once both are gone, though each saw the other still on it', async () => {
    await db.infrastructure.saveDeployment(app('books'));
    await db.infrastructure.saveDeployment(app('notes'));
    await working(() => Promise.all([destroy('books'), destroy('notes')]));
    expect(host.active).toBe(false);
    expect(host.wantedNow).toBe(false);
    expect((await stored()).status).toBe('stopped');
  });
});

describe('a machine\'s own cluster under a piece of a Koala\'s setup', () => {
  it('a piece for the machine starts k3s there, records it running with its kubeconfig sealed, hands the piece that kubeconfig, and stops k3s once nothing else is on it', async () => {
    const target: ProvisionTarget = { kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: DESK.id };
    const args: ProvisionPieceInput = { ownerId: 'bo', recordId: `provision-machine-desk~${Math.random().toString(36).slice(2, 8)}`, target, revision: 3, piece: 'monitoring' };
    const result = await working(async () => (await world.client.workflow.start<typeof ProvisionPieceWorkflow>('ProvisionPieceWorkflow', provisionPieceStart(args, QUEUE))).result());
    expect(result).toEqual({ ok: true });
    expect(handed).toEqual([{ activity: 'piece', kubeconfig: ONE_MESH }]);
    expect(host.busyWhileStarting).toEqual(['starting its cluster']);
    expect(host.active).toBe(false);
    expect(host.wantedNow).toBe(false);
    const record = await stored();
    expect(record.status).toBe('stopped');
    expect(decryptValue(record.kubeconfigEnc!, KEY)).toBe(ONE_MESH);
  });
});

describe('work on a machine that is not connected', () => {
  it('a deploy waits for the machine, and goes on once the machine connects', async () => {
    const outcome = await offline(async (connect) => {
      const deploying = deploy('books');
      await watched;
      expect(handed).toEqual([]);
      return connect(() => deploying);
    });
    expect(outcome).toMatchObject({ status: 'deployed', workload: 'healthy' });
    expect(handed).toEqual([{ activity: 'deploy', kubeconfig: ONE_MESH }, { activity: 'check', kubeconfig: ONE_MESH }]);
  });

  it('a deploy waiting for a machine that is removed ends failed, saying the machine was removed', async () => {
    await offline(async () => {
      const deploying = deploy('books');
      await watched;
      await db.machines.deleteLocalAgentDevice(DESK.id);
      await expect(deploying).rejects.toMatchObject({ cause: { message: 'desk was removed, so what waited for it ends' } });
    });
    expect(handed).toEqual([]);
  });

  it('a piece of a Koala\'s setup waiting for a machine that is removed ends failed, saying the machine was removed', async () => {
    const target: ProvisionTarget = { kind: 'machine', clusterId: 'machine-desk', machine: 'desk', deviceId: DESK.id };
    const args: ProvisionPieceInput = { ownerId: 'bo', recordId: `provision-machine-desk~${Math.random().toString(36).slice(2, 8)}`, target, revision: 3, piece: 'monitoring' };
    const result = await offline(async () => {
      const piece = (await world.client.workflow.start<typeof ProvisionPieceWorkflow>('ProvisionPieceWorkflow', provisionPieceStart(args, QUEUE))).result();
      await watched;
      await db.machines.deleteLocalAgentDevice(DESK.id);
      return piece;
    });
    expect(result).toEqual({ ok: false, why: 'desk was removed, so what waited for it ends' });
    expect(handed).toEqual([]);
  });
});
