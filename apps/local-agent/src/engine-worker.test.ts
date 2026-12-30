import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeConnection, Runtime, Worker } from '@temporalio/worker';
import { OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE } from '@koala/engine-core/workflow-owner';
import { startDeviceWorker, startMachineWorker, untilWorkerFailed, type DeviceWorkerOptions } from './engine-worker.js';

interface FakeConnection {
  metadata: Array<Record<string, string>>;
  setMetadata(metadata: Record<string, string>): Promise<void>;
  workflowService: { describeNamespace(): Promise<unknown>; listWorkflowExecutions(): Promise<unknown> };
  operatorService: { listSearchAttributes(): Promise<{ customAttributes: Record<string, unknown> }> };
}

const REGISTERED = 1;

const temporal = vi.hoisted(() => ({ namespace: async (): Promise<unknown> => ({}) }));

vi.mock('@temporalio/worker', () => ({
  Runtime: { install: vi.fn() },
  Worker: { create: vi.fn(async (options: unknown) => ({ options, stateSubject: { subscribe: () => ({ unsubscribe: () => undefined }) } })) },
  NativeConnection: { connect: vi.fn() },
}));

let connection: FakeConnection;
beforeEach(() => {
  temporal.namespace = async () => ({ namespaceInfo: { name: 'default', state: REGISTERED } });
  connection = {
    metadata: [],
    setMetadata: async (metadata) => { connection.metadata.push(metadata); },
    workflowService: { describeNamespace: () => temporal.namespace(), listWorkflowExecutions: async () => ({}) },
    operatorService: { listSearchAttributes: async () => ({ customAttributes: { [OWNER_ATTRIBUTE.name]: 1, [PROJECT_ATTRIBUTE.name]: 1 } }) },
  };
  vi.mocked(NativeConnection.connect).mockReset().mockImplementation(async () => connection as never);
  vi.mocked(Runtime.install).mockClear();
  vi.mocked(Worker.create).mockClear();
});

const options = (ready: string[], said: string[] = []): DeviceWorkerOptions => ({
  rootDir: '/home/ada/koala',
  deviceId: 'device-1',
  hides: async () => [],
  address: 'koala.test:7233',
  tls: { ca: 'the install\'s own CA', serverName: 'temporal.koala.test' },
  token: 'access-1',
  payloads: { ring: { current: 'a-payload-key-for-the-unit-tier' }, blobs: { put: async () => undefined, get: async () => new Map() } },
  onReady: (queue) => ready.push(queue),
  say: (line) => said.push(line),
});

describe('a machine taking work from its Koala\'s Temporal', () => {
  it('serves only its own queue, with the token root gave it, once the namespace is set up', async () => {
    const ready: string[] = [];
    await startDeviceWorker(options(ready));
    expect(vi.mocked(NativeConnection.connect).mock.calls[0]![0]).toMatchObject({ address: 'koala.test:7233', metadata: { authorization: 'Bearer access-1' } });
    const created = vi.mocked(Worker.create).mock.calls[0]![0] as { taskQueue: string; namespace: string; activities: Record<string, unknown> };
    expect(created.taskQueue).toBe('device-device-1');
    expect(created.namespace).toBe('default');
    expect(Object.keys(created.activities).sort()).toEqual(['EngineToolActivity', 'ExternalAgentActivity', 'MachineClusterActivity', 'MachineGitActivity', 'StopMachineWorkActivity']);
    expect(ready).toEqual(['device-device-1']);
  });

  it('carries on with the fresh token it is handed', async () => {
    const worker = await startDeviceWorker(options([]));
    await worker.setToken('access-2');
    expect(connection.metadata).toEqual([{ authorization: 'Bearer access-2' }]);
  });

  it('takes no work and is not ready when its Koala\'s Temporal refuses it for good', async () => {
    const ready: string[] = [];
    temporal.namespace = async () => { throw Object.assign(new Error('Request unauthorized'), { code: 7, details: 'Request unauthorized' }); };
    await expect(startDeviceWorker(options(ready))).rejects.toThrow('Temporal\'s namespace default cannot be set up');
    expect(Worker.create).not.toHaveBeenCalled();
    expect(ready).toEqual([]);
  });

  it('turns worker heartbeats off before connecting to Temporal, installing the runtime once across worker restarts', async () => {
    const order: string[] = [];
    vi.mocked(Runtime.install).mockImplementation((opts) => {
      order.push(`install:${String(opts.workerHeartbeatInterval)}`);
      return {} as never;
    });
    vi.mocked(NativeConnection.connect).mockImplementation(async () => {
      order.push('connect');
      return connection as never;
    });

    await startMachineWorker(options([]));
    await startMachineWorker(options([]));

    expect(Runtime.install).toHaveBeenCalledTimes(1);
    expect(Runtime.install).toHaveBeenCalledWith({ workerHeartbeatInterval: 0 });
    expect(order).toEqual(['install:0', 'connect', 'connect']);
  });
});

describe('a machine\'s worker failing', () => {
  const states = () => {
    const heard: Array<(state: string) => void> = [];
    let unsubscribed = 0;
    const worker = { stateSubject: { subscribe: (listener: (state: string) => void) => { heard.push(listener); return { unsubscribe: () => { unsubscribed += 1; } }; } } } as unknown as Worker;
    return { worker, change: (state: string) => { for (const listener of heard) listener(state); }, unsubscribed: () => unsubscribed };
  };

  it('is told once the worker turns FAILED, and not for the states before it', async () => {
    const { worker, change, unsubscribed } = states();
    let failed = false;
    const watching = untilWorkerFailed(worker).then(() => { failed = true; });
    change('RUNNING');
    change('STOPPING');
    await new Promise((settled) => setImmediate(settled));
    expect(failed).toBe(false);
    change('FAILED');
    await watching;
    expect(failed).toBe(true);
    expect(unsubscribed()).toBe(1);
  });
});
