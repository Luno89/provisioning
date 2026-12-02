import { afterEach, describe, expect, it, vi } from 'vitest';
import { keptRunning, onceTemporalAnswers } from './worker-interceptors.js';

const saying = () => ({ tag: '[ClusterWorker]', logger: { warn: vi.fn() }, dependencies: { failed: vi.fn() } });

const outcomeOf = (started: Promise<unknown>): Promise<unknown> => started.then((worker) => ({ worker }), (err: unknown) => ({ err }));

afterEach(() => { vi.useRealTimers(); });

describe('a backend worker started once Temporal answers', () => {
  it('stops with why at once when the worker can never be made, as when its workflows do not bundle, and never says Temporal is down', async () => {
    vi.useFakeTimers();
    const said = saying();
    const start = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('UnhandledSchemeError: Reading from "node:crypto" is not handled by plugins'))
      .mockResolvedValue('worker');
    const outcome = outcomeOf(onceTemporalAnswers(start, said));
    await vi.runAllTimersAsync();
    const { err } = await outcome as { err?: Error };
    expect(err?.message).toBe('[ClusterWorker] cannot start: UnhandledSchemeError: Reading from "node:crypto" is not handled by plugins');
    expect(start).toHaveBeenCalledTimes(1);
    expect(said.dependencies.failed).not.toHaveBeenCalled();
  });

  it('says Temporal is down while it cannot be reached and starts the worker once it answers', async () => {
    vi.useFakeTimers();
    const said = saying();
    const unreachable = Object.assign(new Error('Connection refused'), { name: 'TransportError' });
    const start = vi.fn<() => Promise<string>>().mockRejectedValueOnce(unreachable).mockResolvedValue('worker');
    const outcome = outcomeOf(onceTemporalAnswers(start, said));
    await vi.runAllTimersAsync();
    expect(await outcome).toEqual({ worker: 'worker' });
    expect(said.dependencies.failed).toHaveBeenCalledWith('temporal', unreachable);
  });
});

describe('the engine worker kept running for as long as it runs', () => {
  it('makes the worker again, saying Temporal is down, when its run is cut off by Temporal going away, and ends once a run ends', async () => {
    vi.useFakeTimers();
    const said = saying();
    const gone = Object.assign(new Error('Connection refused'), { name: 'TransportError' });
    const runs = [() => Promise.reject(gone), () => Promise.resolve()];
    let made = 0;
    const outcome = outcomeOf(keptRunning(async () => { const run = runs[made++]!; return { run }; }, said));
    await vi.runAllTimersAsync();
    expect(await outcome).toEqual({ worker: undefined });
    expect(made).toBe(2);
    expect(said.dependencies.failed).toHaveBeenCalledWith('temporal', gone);
  });

  it('stops with why at once when its run is refused for good, rather than making it again forever', async () => {
    vi.useFakeTimers();
    const said = saying();
    let made = 0;
    const outcome = outcomeOf(keptRunning(async () => { made += 1; return { run: () => Promise.reject(new Error('this process was not given where to read which projects and accounts are being removed')) }; }, said));
    await vi.runAllTimersAsync();
    const { err } = await outcome as { err?: Error };
    expect(err?.message).toBe('[ClusterWorker] cannot keep running: this process was not given where to read which projects and accounts are being removed');
    expect(made).toBe(1);
  });
});
