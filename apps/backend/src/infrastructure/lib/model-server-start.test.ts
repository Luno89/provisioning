import { describe, expect, it } from 'vitest';
import { neverRecovers, serverCrash, serverPhase, withoutStartingProbes } from './model-server-start.js';

const lines = (...said: string[]) => said.join('\n');

describe('the phase a model server says it is in', () => {
  it('reads vLLM\'s own lines, each phase only ever moving on', () => {
    expect(serverPhase('INFO starting vllm')).toBeUndefined();
    expect(serverPhase(lines('Starting to load model /root/.cache/huggingface/m...', 'Loading safetensors checkpoint shards: 40% Completed'))).toBe('loading-weights');
    expect(serverPhase(lines('Loading weights took 48.21 seconds', 'Dynamo bytecode transform time: 9.1 s'))).toBe('compiling');
    expect(serverPhase(lines('torch.compile takes 58.03 s in total', 'Capturing CUDA graphs (mixed prefill-decode, PIECEWISE): 40%'))).toBe('warming-up');
    expect(serverPhase(lines('Capturing CUDA graphs', 'Starting vLLM API server 0 on http://0.0.0.0:8000', 'Application startup complete.'))).toBe('ready');
    expect(serverPhase(lines('Application startup complete.', 'Loading weights took 1 s'))).toBe('ready');
  });

  it('reads TabbyAPI\'s own lines', () => {
    expect(serverPhase('Loading model: /app/models/m')).toBe('loading-weights');
    expect(serverPhase(lines('Loading model: /app/models/m', 'Model successfully loaded.', 'Uvicorn running on http://0.0.0.0:5000'))).toBe('ready');
  });
});

describe('how a model server crashed', () => {
  const OOM = 'torch.OutOfMemoryError: HIP out of memory. Tried to allocate 1.17 GiB.';

  it('says running out of GPU memory in plain words, with the phase it was in and its own line', () => {
    expect(serverCrash(lines('Loading weights took 48.21 seconds', 'torch.compile takes 58 s in total', '  File "gpu_worker.py", line 263, in determine_available_memory', OOM))).toEqual({ kind: 'out-of-gpu-memory', said: 'ran out of GPU memory', phase: 'warming-up', line: OOM });
    expect(serverCrash(lines('Loading weights took 1 s', 'torch.cuda.OutOfMemoryError: CUDA out of memory.'))).toMatchObject({ kind: 'out-of-gpu-memory', phase: 'loading-weights' });
  });

  it('names any other error the server ended with by its own last error line', () => {
    expect(serverCrash(lines('Starting to load model m', 'ValueError: Unknown quantization method: mxfp4.'))).toEqual({ kind: 'ValueError', said: 'stopped with ValueError', phase: 'loading-weights', line: 'ValueError: Unknown quantization method: mxfp4.' });
  });

  it('is unknown when the log holds no error line, left to the rollout\'s own count of tries', () => {
    expect(serverCrash(lines('Starting to load model m', 'Killed'))).toBeUndefined();
  });
});

describe('a model server that will never start', () => {
  const crash = { kind: 'out-of-gpu-memory', said: 'ran out of GPU memory', phase: 'warming-up' as const, line: 'torch.OutOfMemoryError: HIP out of memory.' };

  it('is one that crashed the same way in the same phase on two of its tries', () => {
    expect(neverRecovers({ 'p/vllm/1': crash })).toBeUndefined();
    expect(neverRecovers({ 'p/vllm/1': crash, 'p/vllm/2': { ...crash, phase: 'compiling' } })).toBeUndefined();
    expect(neverRecovers({ 'p/vllm/1': crash, 'p/vllm/2': { ...crash, kind: 'ValueError' } })).toBeUndefined();
    expect(neverRecovers({ 'p/vllm/1': crash, 'q/vllm/1': crash })).toBe('the model server ran out of GPU memory while warming up, the same way twice, so it will not start as it is set up\ntorch.OutOfMemoryError: HIP out of memory.');
  });
});

describe('what a starting server is warned of', () => {
  const event = (reason: string, message: string, pod = 'p') => ({ kind: 'Event', type: 'Warning', reason, message, involvedObject: { kind: 'Pod', name: pod } });

  it('leaves out its own probes being refused, keeping every other warning and every other pod\'s', () => {
    const items = [{ kind: 'Pod', metadata: { name: 'p' } }, event('Unhealthy', 'Readiness probe failed: connection refused'), event('BackOff', 'Back-off restarting'), event('Unhealthy', 'Readiness probe failed: connection refused', 'other')];
    expect(withoutStartingProbes(items, 'p')).toEqual([items[0], items[2], items[3]]);
  });
});
