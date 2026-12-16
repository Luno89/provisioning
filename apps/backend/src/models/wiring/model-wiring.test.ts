import { describe, expect, it, vi } from 'vitest';
import { DependencyStates } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { testKeys } from '../../platform/testing/keys.js';
import { createToolCallParsers } from './model-wiring.js';

describe('wiring tool call parsers', () => {
  it('probes an uncached custom server image on the configured cluster through ClusterAccess.kubectl and caches its parsers', async () => {
    const db = memoryDatabase();
    const dependencies = new DependencyStates({ process: 'backend', described: ['huggingface'] });
    const kubectl = vi.fn(async (_clusterId: string, _argv: string[]) => 'INFO booting\n["hermes", "mistral"]');
    const parsers = createToolCallParsers({
      db,
      dataKey: testKeys('tool-parsers-probe').data,
      huggingFaceUrl: 'https://huggingface.co',
      dependencies,
      clusterAccess: { kubectl },
      probeClusterId: 'machine-desk',
    });

    const listed = await parsers.list({ appType: 'vllm', webTag: 'v0.8.0' });
    expect(listed.map((entry) => entry.parser)).toEqual(['hermes', 'mistral']);
    expect(kubectl).toHaveBeenCalledTimes(1);
    expect(kubectl.mock.calls[0]![0]).toBe('machine-desk');
    expect(kubectl.mock.calls[0]![1]).toContain('--image=vllm/vllm-openai:v0.8.0');
  });

  it('refuses an uncached custom server image without calling kubectl when no probe cluster exists', async () => {
    const db = memoryDatabase();
    const dependencies = new DependencyStates({ process: 'backend', described: ['huggingface'] });
    const kubectl = vi.fn(async () => '["hermes"]');
    const parsers = createToolCallParsers({
      db,
      dataKey: testKeys('tool-parsers-none').data,
      huggingFaceUrl: 'https://huggingface.co',
      dependencies,
      clusterAccess: { kubectl },
      probeClusterId: undefined,
    });

    await expect(parsers.list({ appType: 'vllm', webTag: 'v0.8.0' })).rejects.toThrow(/vllm\/vllm-openai:v0\.8\.0/);
    expect(kubectl).not.toHaveBeenCalled();
  });
});
