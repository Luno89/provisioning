import { describe, expect, it } from 'vitest';
import { MODEL_SERVERS, loadProgressWords, neverRecovers, radianceLoadProgress, serverCrash, serverPhase, withoutStartingProbes } from './model-server-start.js';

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

  it('reads TabbyAPI\'s own lines, which say nothing between loading and serving and keep Uvicorn\'s own startup lines quiet', () => {
    const loading = lines(
      '09:14:02.118 INFO:     Context: max_seq_len 32,768 tokens (config), cache_size 32,768 tokens',
      '09:14:02.120 INFO:     Recurrent state storage: fp16',
      '09:14:02.301 INFO:     Loading model /app/models/turboderp-qwen3-8b-exl3-4-0bpw (single GPU)',
    );
    expect(serverPhase(loading)).toBe('loading-weights');
    const loaded = lines(
      loading,
      'Loading model modules ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 100% 38/38 0:00:00',
      'Warming up            ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 100% 12/12 0:00:00',
      '09:15:01.884 INFO:     Warmup finished in 9.8 s',
      '09:15:01.902 INFO:     Model loaded in 59.6 s',
    );
    expect(serverPhase(loaded)).toBe('loading-weights');
    expect(serverPhase(lines(loaded, '09:15:01.990 INFO:     Serving OAI API on http://0.0.0.0:5000 (docs at', '                        http://0.0.0.0:5000/redoc)'))).toBe('ready');
  });

  it('includes Radiance among watched model servers and reads its HTTP load_progress from /v1/models and /admin/fleet', () => {
    expect(MODEL_SERVERS.has('radiance')).toBe(true);
    expect(radianceLoadProgress({ object: 'list', data: [{ id: 'org/m', status: 'loading', load_progress: { phase: 'preparing' } }] }))
      .toEqual({ phase: 'loading-weights', load: { phase: 'preparing' } });
    expect(radianceLoadProgress({ object: 'list', data: [{ id: 'org/m', status: 'loading', load_progress: { phase: 'reading', read_bytes: 12_400_000_000, total_bytes: 32_000_000_000 } }] }))
      .toEqual({ phase: 'loading-weights', load: { phase: 'reading', readBytes: 12_400_000_000, totalBytes: 32_000_000_000 } });
    expect(radianceLoadProgress({ models: [{ id: 'org/m', status: 'loading', load_progress: { phase: 'starting' } }] }))
      .toEqual({ phase: 'warming-up', load: { phase: 'starting' } });
    expect(radianceLoadProgress({ object: 'list', data: [{ id: 'org/m', status: 'ready', max_model_len: 131072 }] }))
      .toEqual({ phase: 'ready' });
    expect(radianceLoadProgress({ object: 'list', data: [] })).toBeUndefined();
    expect(radianceLoadProgress(null)).toBeUndefined();
    expect(loadProgressWords({ phase: 'preparing' })).toBe('preparing its weights');
    expect(loadProgressWords({ phase: 'reading', readBytes: 12_400_000_000, totalBytes: 32_000_000_000 })).toBe('loading its weights (12.4 GB of 32.0 GB)');
    expect(loadProgressWords({ phase: 'starting' })).toBe('warming up');
  });
});

describe('how a model server crashed', () => {
  const OOM = 'torch.OutOfMemoryError: HIP out of memory. Tried to allocate 1.17 GiB.';

  it('says running out of GPU memory in plain words, with the phase it was in and its own line', () => {
    expect(serverCrash(lines('Loading weights took 48.21 seconds', 'torch.compile takes 58 s in total', '  File "gpu_worker.py", line 263, in determine_available_memory', OOM))).toEqual({ kind: 'out-of-gpu-memory', said: 'ran out of GPU memory', phase: 'warming-up', line: OOM });
    expect(serverCrash(lines('Loading weights took 1 s', 'torch.cuda.OutOfMemoryError: CUDA out of memory.'))).toMatchObject({ kind: 'out-of-gpu-memory', phase: 'loading-weights' });
  });

  it('reads TabbyAPI running out of GPU memory while loading from the traceback it ends with', () => {
    const OOM_CUDA = 'torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB. GPU 0 has a total capacity of 23.56 GiB of which 1.02 GiB is free.';
    expect(serverCrash(lines(
      '09:14:02.301 INFO:     Loading model /app/models/turboderp-qwen3-32b-exl3-6-0bpw (single GPU)',
      '09:14:40.017 INFO:     Model load failed, releasing the partially loaded model.',
      'Traceback (most recent call last):',
      '  File "/app/main.py", line 290, in <module>',
      '    entrypoint()',
      OOM_CUDA,
    ))).toEqual({ kind: 'out-of-gpu-memory', said: 'ran out of GPU memory', phase: 'loading-weights', line: OOM_CUDA });
  });

  it('names any other error the server ended with by its own last error line', () => {
    expect(serverCrash(lines('Starting to load model m', 'ValueError: Unknown quantization method: mxfp4.'))).toEqual({ kind: 'ValueError', said: 'stopped with ValueError', phase: 'loading-weights', line: 'ValueError: Unknown quantization method: mxfp4.' });
  });

  it('reads Radiance out-of-memory and startup errors from its stderr lines', () => {
    expect(serverCrash(lines('loading model org/m', 'ERROR: hipErrorOutOfMemory: GPU out of memory allocating KV cache'))).toEqual({
      kind: 'out-of-gpu-memory',
      said: 'ran out of GPU memory',
      phase: 'warming-up',
      line: 'ERROR: hipErrorOutOfMemory: GPU out of memory allocating KV cache',
    });
    expect(serverCrash(lines('Error: unsupported weight format MXFP4'))).toEqual({
      kind: 'server-error',
      said: 'stopped with an error',
      line: 'Error: unsupported weight format MXFP4',
    });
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
