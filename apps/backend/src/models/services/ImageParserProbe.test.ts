import { describe, expect, it, vi } from 'vitest';
import { imageParserProbeOnCluster } from './ImageParserProbe.js';

describe('probing a custom server image inside the cluster', () => {
  it('returns an empty list for Radiance without starting a pod', async () => {
    const kubectl = vi.fn<(...args: [string[]]) => Promise<string>>();
    const probe = imageParserProbeOnCluster({ kubectl, podName: () => 'probe-1' });
    expect(await probe.read('stilldeadcode/radiance:2.10.0', 'radiance')).toEqual([]);
    expect(kubectl).not.toHaveBeenCalled();
  });

  it('runs a one-shot pod without a service account token and parses the registered parsers', async () => {
    const kubectl = vi.fn<(argv: string[]) => Promise<string>>(async () => 'INFO starting\n["hermes", "mistral"]');
    const probe = imageParserProbeOnCluster({ kubectl, namespace: 'koala-models', podName: () => 'probe-vllm-1' });
    expect(await probe.read('vllm/vllm-openai:v0.8.0', 'vllm')).toEqual(['hermes', 'mistral']);
    expect(kubectl).toHaveBeenCalledTimes(1);
    const argv = kubectl.mock.calls[0]![0];
    expect(argv).toContain('run');
    expect(argv).toContain('probe-vllm-1');
    expect(argv).toContain('--image=vllm/vllm-openai:v0.8.0');
    expect(argv).toContain('--restart=Never');
    expect(argv).toContain('--rm');
    expect(argv).toContain('--attach');
    expect(argv.some((arg) => arg.includes('"automountServiceAccountToken":false'))).toBe(true);
  });

  it('throws clearly when the cluster command returns invalid parser output', async () => {
    const kubectl = vi.fn<(argv: string[]) => Promise<string>>(async () => 'boom');
    const probe = imageParserProbeOnCluster({ kubectl, podName: () => 'probe-bad' });
    await expect(probe.read('vllm/vllm-openai:bad', 'vllm')).rejects.toThrow(/vllm\/vllm-openai:bad/);
  });

  it('defaults to the koala-models namespace and a unique probe pod name when none are passed', async () => {
    const kubectl = vi.fn<(argv: string[]) => Promise<string>>(async () => '["hermes"]');
    const probe = imageParserProbeOnCluster({ kubectl });
    expect(await probe.read('vllm/vllm-openai:v0.9.0', 'vllm')).toEqual(['hermes']);
    const argv = kubectl.mock.calls[0]![0];
    expect(argv[0]).toBe('run');
    expect(argv[1]).toMatch(/^koala-parser-probe-[0-9a-f]{8}$/);
    expect(argv.slice(2, 4)).toEqual(['-n', 'koala-models']);
  });
});
