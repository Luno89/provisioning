import { describe, expect, it } from 'vitest';
import { FREE_CORES_QUERY, MEASURED_SECONDS_QUERY, freeCpuOverHour } from './free-cpu.js';

const answering = (answers: Record<string, number | undefined>) => ({
  query: async (query: string) => {
    const value = answers[query];
    return value === undefined ? [] : [{ metric: {}, value }];
  },
});

describe('the machine\'s free CPU over the last hour, from its Prometheus', () => {
  it('is the idle cores averaged over the hour, and how long of that hour was measured', async () => {
    expect(await freeCpuOverHour(answering({ [FREE_CORES_QUERY]: 1.25, [MEASURED_SECONDS_QUERY]: 3600 }))).toEqual({ freeCores: 1.25, measuredSeconds: 3600 });
  });

  it('is measured for no time at all when Prometheus holds nothing yet', async () => {
    expect(await freeCpuOverHour(answering({}))).toEqual({ freeCores: 0, measuredSeconds: 0 });
  });

  it('says so when the hour was measured but no idle rate comes of it, rather than read it as none free', async () => {
    await expect(freeCpuOverHour(answering({ [MEASURED_SECONDS_QUERY]: 3600 }))).rejects.toThrow('Prometheus has 60 min of this machine\'s CPU but no rate of its idle cores over the hour');
  });
});
