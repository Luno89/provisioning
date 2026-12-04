import { describe, expect, it } from 'vitest';
import { FREE_CORES_QUERY, MEASURED_SECONDS_QUERY } from '../lib/free-cpu.js';
import { freeCpuThrough } from './free-cpu.js';

describe('the free CPU of a Koala\'s own machine', () => {
  it('is asked of the Prometheus on that machine\'s cluster', async () => {
    const asked: string[] = [];
    const answers: Record<string, string> = { [FREE_CORES_QUERY]: '2.5', [MEASURED_SECONDS_QUERY]: '3600' };
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      const query = new URL(url).searchParams.get('query') ?? '';
      return new Response(JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [{ metric: {}, value: [0, answers[query]] }] } }));
    }) as unknown as typeof fetch;
    const free = freeCpuThrough({ serviceUrl: async (clusterId) => `http://proxy/${clusterId}/prometheus` }, fetchImpl);
    expect(await free('desk')).toEqual({ freeCores: 2.5, measuredSeconds: 3600 });
    expect(asked.every((url) => url.startsWith('http://proxy/desk/prometheus/api/v1/query?'))).toBe(true);
  });
});
