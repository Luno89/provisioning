import { afterAll, describe, expect, it } from 'vitest';
import { Runtime } from '@temporalio/worker';
import { installDeviceWorkerRuntime } from './engine-worker.js';

afterAll(async () => {
  await Runtime._instance?.shutdown();
});

describe('the machine worker\'s Temporal runtime', () => {
  it('disables worker heartbeats in Temporal\'s core runtime and keeps them off across restarts and idle runtime shutdown', async () => {
    installDeviceWorkerRuntime();
    expect(Runtime.instance().options.runtimeOptions.workerHeartbeatIntervalMillis).toBeNull();

    installDeviceWorkerRuntime();
    expect(Runtime.instance().options.runtimeOptions.workerHeartbeatIntervalMillis).toBeNull();

    await Runtime.instance().shutdown();
    expect(Runtime.instance().options.runtimeOptions.workerHeartbeatIntervalMillis).toBeNull();
  });
});
