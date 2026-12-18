import { describe, expect, it } from 'vitest';
import { holdingAGpu } from './gpus-free.js';

const MACHINE = 'machine-m1';

describe('the apps on this machine that ask for its GPUs before a suite deploys', () => {
  it('names every model server that asks for a GPU, Radiance included, as Koala reads its GPU request', () => {
    const apps = [
      { name: 'v', appType: 'vllm', clusterId: MACHINE, status: 'running', vllmGpuCount: 1 },
      { name: 't', appType: 'tabbyapi', clusterId: MACHINE, status: 'running', tabbyGpuCount: 2 },
      { name: 'shared-model', appType: 'radiance', clusterId: MACHINE, status: 'running', radianceGpuCount: 1 },
    ];
    expect(holdingAGpu(apps, MACHINE)).toEqual(['v (running)', 't (running)', 'shared-model (running)']);
  });

  it('leaves out apps that ask for no GPU, and apps on other machines', () => {
    const apps = [
      { name: 'odoo', appType: 'odoo', clusterId: MACHINE, status: 'running' },
      { name: 'elsewhere', appType: 'radiance', clusterId: 'machine-other', status: 'running', radianceGpuCount: 1 },
    ];
    expect(holdingAGpu(apps, MACHINE)).toEqual([]);
  });
});
