import { describe, it, expect } from 'vitest';
import { DeviceWorkerHost, runningWorkerOf, type After, type RunningWorker } from './device-worker-host.js';

const fakeWorker = () => {
  let finish: () => void = () => {};
  const ran = new Promise<void>((resolve) => { finish = resolve; });
  const worker: RunningWorker & { stopped: boolean; broken: boolean; end(): void } = {
    stopped: false,
    broken: false,
    run: () => ran,
    shutdown() { worker.stopped = true; finish(); },
    failed: () => worker.broken,
    end: () => finish(),
  };
  return worker;
};

describe('the machine\'s engine worker follows the payload key it is given', () => {
  it('starts once it has the key, and leaves a running worker alone when the key is the same', async () => {
    const started: ReturnType<typeof fakeWorker>[] = [];
    const host = new DeviceWorkerHost(async () => { const worker = fakeWorker(); started.push(worker); return worker; }, () => {});
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    expect(started).toHaveLength(1);
    expect(started[0]!.stopped).toBe(false);
  });

  it('starts again with a new key, stopping the worker that had the old one', async () => {
    const started: ReturnType<typeof fakeWorker>[] = [];
    const lines: string[] = [];
    const host = new DeviceWorkerHost(async () => { const worker = fakeWorker(); started.push(worker); return worker; }, (line) => lines.push(line));
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    await host.connected(async () => ({ ring: { current: 'b'.repeat(64), previous: ['a'.repeat(64)] } }));
    expect(started).toHaveLength(2);
    expect(started[0]!.stopped).toBe(true);
    expect(started[1]!.stopped).toBe(false);
    expect(lines).toContain('Koala\'s payload key or the way to its Temporal changed, so the engine worker starts again with it');
  });

  it('keeps the worker it has when the key cannot be fetched, and starts one again after it stopped', async () => {
    const started: ReturnType<typeof fakeWorker>[] = [];
    const lines: string[] = [];
    const host = new DeviceWorkerHost(async () => { const worker = fakeWorker(); started.push(worker); return worker; }, (line) => lines.push(line));
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    await host.connected(async () => { throw new Error('this machine is not connected to Koala right now'); });
    expect(started).toHaveLength(1);
    expect(lines).toContain('the engine worker could not start: this machine is not connected to Koala right now');
    started[0]!.end();
    await new Promise((resolve) => setImmediate(resolve));
    expect(host.fingerprint).toBeUndefined();
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    expect(started).toHaveLength(2);
  });

  it('starts again when Koala names another way to its Temporal, as when machines move to the gateway', async () => {
    const started: { address?: string | undefined }[] = [];
    const host = new DeviceWorkerHost(async (settings) => { started.push({ address: settings.temporal?.address }); return fakeWorker(); }, () => {});
    const ring = { current: 'a'.repeat(64) };
    await host.connected(async () => ({ ring, temporal: { address: '100.64.0.7:7233', namespace: 'default', ca: 'the-ca', serverName: 'luno-temporal' } }));
    await host.connected(async () => ({ ring, temporal: { address: '100.64.0.7:7234', namespace: 'default', ca: 'the-ca', serverName: 'luno-temporal' } }));
    await host.connected(async () => ({ ring, temporal: { address: '100.64.0.7:7234', namespace: 'default', ca: 'the-ca', serverName: 'luno-temporal' } }));
    expect(started).toEqual([{ address: '100.64.0.7:7233' }, { address: '100.64.0.7:7234' }]);
  });

  it('keeps trying, waiting longer each time, when Temporal or the gateway refuses it, and starts over once a worker has run a while', async () => {
    const pending: { ms: number; then: () => void }[] = [];
    const after: After = (ms, then) => { const entry = { ms, then }; pending.push(entry); return () => { pending.splice(pending.indexOf(entry), 1); }; };
    let now = 0;
    let refuse = true;
    const started: ReturnType<typeof fakeWorker>[] = [];
    const host = new DeviceWorkerHost(async () => {
      if (refuse) throw new Error('Failed to call GetSystemInfo: transport error');
      const worker = fakeWorker();
      started.push(worker);
      return worker;
    }, () => {}, after, () => now);
    const settings = async () => ({ ring: { current: 'a'.repeat(64) } });
    const fire = async () => { const next = pending.shift()!; next.then(); await new Promise((resolve) => setImmediate(resolve)); return next.ms; };

    const within = (most: number) => pending.length === 1 && pending[0]!.ms >= most / 2 && pending[0]!.ms <= most;

    await host.connected(settings);
    expect(within(5_000)).toBe(true);
    await fire();
    expect(within(10_000)).toBe(true);
    refuse = false;
    await fire();
    expect(started).toHaveLength(1);
    expect(pending).toHaveLength(0);

    now += 120_000;
    started[0]!.end();
    await new Promise((resolve) => setImmediate(resolve));
    expect(within(5_000)).toBe(true);
    await fire();
    expect(started).toHaveLength(2);

    await host.stop();
    expect(pending).toHaveLength(0);
  });

  it('pauses before an update: stops taking work, waits for what it took to finish, and starts only once resumed', async () => {
    const pending: { ms: number; then: () => void }[] = [];
    const after: After = (ms, then) => { const entry = { ms, then }; pending.push(entry); return () => { pending.splice(pending.indexOf(entry), 1); }; };
    const started: ReturnType<typeof fakeWorker>[] = [];
    let drained: () => void = () => {};
    const host = new DeviceWorkerHost(async () => {
      const worker = fakeWorker();
      const shutdown = worker.shutdown.bind(worker);
      worker.shutdown = () => { worker.stopped = true; drained = shutdown; };
      started.push(worker);
      return worker;
    }, () => {}, after);
    const settings = async () => ({ ring: { current: 'a'.repeat(64) } });
    await host.connected(settings);
    let paused = false;
    const pausing = host.pause().then(() => { paused = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(started[0]!.stopped).toBe(true);
    expect(paused).toBe(false);
    drained();
    await pausing;
    expect(host.fingerprint).toBeUndefined();
    await host.connected(settings);
    expect(started).toHaveLength(1);
    expect(pending).toHaveLength(0);
    await host.resume();
    expect(started).toHaveLength(2);
    expect(host.fingerprint).toBeDefined();
  });

  it('starts a fresh worker once Koala is back when the one it had failed and never finished stopping, as when its token could not be checked while root was down', async () => {
    const started: ReturnType<typeof fakeWorker>[] = [];
    const lines: string[] = [];
    const host = new DeviceWorkerHost(async () => {
      const worker = fakeWorker();
      worker.shutdown = () => { worker.stopped = true; };
      started.push(worker);
      return worker;
    }, (line) => lines.push(line));
    const settings = async () => ({ ring: { current: 'a'.repeat(64) } });
    await host.connected(settings);
    started[0]!.broken = true;
    await host.connected(settings);
    expect(started).toHaveLength(2);
    expect(started[1]!.broken).toBe(false);
    expect(lines).toContain('the engine worker had failed and could not finish stopping, so a fresh one starts');
    started[1]!.broken = true;
    await host.stop();
    expect(host.fingerprint).toBeUndefined();
  });

  it('tries again on the layer\'s backoff, 5 s doubling to a minute and never more', async () => {
    const pending: { ms: number; then: () => void }[] = [];
    const after: After = (ms, then) => { const entry = { ms, then }; pending.push(entry); return () => { pending.splice(pending.indexOf(entry), 1); }; };
    const host = new DeviceWorkerHost(async () => { throw new Error('the gateway refused the connection'); }, () => {}, after);
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    const waits: number[] = [];
    for (let tries = 0; tries < 7; tries += 1) {
      const next = pending.shift()!;
      waits.push(next.ms);
      next.then();
      await new Promise((resolve) => setImmediate(resolve));
    }
    const steps = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000];
    expect(waits.every((wait, at) => wait >= steps[at]! / 2 && wait <= steps[at]!)).toBe(true);
  });
});

describe('a Temporal worker as the host runs it', () => {
  const temporalWorker = (state: string) => {
    const calls: string[] = [];
    return { calls, worker: { run: async () => { calls.push('run'); }, shutdown: () => { calls.push('shutdown'); }, getState: () => state, untilFailed: () => new Promise<void>(() => undefined) } };
  };

  const failingWorker = () => {
    const calls: string[] = [];
    let state = 'RUNNING';
    let fail: () => void = () => undefined;
    const failed = new Promise<void>((done) => { fail = done; });
    const worker = { run: () => new Promise<void>(() => undefined), shutdown: () => { calls.push('shutdown'); }, getState: () => state, untilFailed: () => failed };
    return { calls, worker, fail: () => { state = 'FAILED'; fail(); } };
  };

  it('ends its run once the worker fails, though the SDK never finishes stopping it, as when its token ended', async () => {
    const { calls, worker, fail } = failingWorker();
    const running = runningWorkerOf(worker, () => calls.push('stop'));
    const ran = running.run();
    fail();
    await expect(ran).rejects.toThrow('its Temporal worker failed and could not finish stopping');
    expect(calls).toEqual(['stop']);
    expect(running.failed()).toBe(true);
  });

  it('starts a fresh worker on the layer\'s backoff once the one it had failed, with no word from Koala', async () => {
    const pending: { ms: number; then: () => void }[] = [];
    const after: After = (ms, then) => { const entry = { ms, then }; pending.push(entry); return () => { pending.splice(pending.indexOf(entry), 1); }; };
    const workers: ReturnType<typeof failingWorker>[] = [];
    const lines: string[] = [];
    const host = new DeviceWorkerHost(async () => {
      const made = failingWorker();
      workers.push(made);
      return runningWorkerOf(made.worker, () => undefined);
    }, (line) => lines.push(line), after);
    await host.connected(async () => ({ ring: { current: 'a'.repeat(64) } }));
    workers[0]!.fail();
    await new Promise((resolve) => setImmediate(resolve));
    expect(lines).toEqual(['the engine worker stopped: its Temporal worker failed and could not finish stopping', 'the engine worker starts again within 5s']);
    expect(host.fingerprint).toBeUndefined();
    pending.shift()!.then();
    await new Promise((resolve) => setImmediate(resolve));
    expect(workers).toHaveLength(2);
    expect(host.fingerprint).toBeDefined();
  });

  it('stops keeping its token fresh when its run ends, and asks a running worker to drain', async () => {
    const { calls, worker } = temporalWorker('RUNNING');
    const running = runningWorkerOf(worker, () => calls.push('stop'));
    await running.run();
    running.shutdown();
    expect(calls).toEqual(['run', 'stop', 'stop', 'shutdown']);
    expect(running.failed()).toBe(false);
  });

  it('says a failed worker failed and does not ask it to drain, which the SDK refuses once it is not running', () => {
    const { calls, worker } = temporalWorker('FAILED');
    const running = runningWorkerOf(worker, () => calls.push('stop'));
    running.shutdown();
    expect(calls).toEqual(['stop']);
    expect(running.failed()).toBe(true);
  });
});
