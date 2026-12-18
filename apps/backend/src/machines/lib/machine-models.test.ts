import { describe, expect, it } from 'vitest';
import type { DeploymentMetadata } from '../../platform/index.js';
import {
  annotateDownloadedModels,
  appsUsingModel,
  deploymentModelCache,
  extraCachesOnMachine,
  parsedModelRemoveAnswer,
  parsedModelsListAnswer,
} from './machine-models.js';

const dep = (over: Partial<DeploymentMetadata> = {}): DeploymentMetadata => ({
  id: 'dep-1',
  name: 'qwen',
  clusterId: 'machine-desk',
  ownerId: 'bo',
  strategy: 'native',
  status: 'running',
  appType: 'vllm',
  vllmModel: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4',
  ...over,
});

describe('machine model cache helpers', () => {
  it('maps vllm, tabbyapi and radiance deployments to their cache folder and model folder name', () => {
    expect(deploymentModelCache(dep())).toEqual({
      cache: 'vllm-model-cache',
      folder: 'amd-qwen3-8-27b-quark-awq-mxfp4',
      model: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4',
    });
    expect(deploymentModelCache(dep({ vllmRevision: 'v2', vllmCachePvc: 'fast-cache' }))).toEqual({
      cache: 'fast-cache',
      folder: 'amd-qwen3-8-27b-quark-awq-mxfp4-v2',
      model: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4',
    });
    expect(deploymentModelCache({ ...dep(), appType: 'tabbyapi', vllmModel: '', tabbyModel: 'org/exl2-70b', tabbyRevision: '6bpw' })).toEqual({
      cache: 'tabbyapi-model-cache',
      folder: 'org-exl2-70b-6bpw',
      model: 'org/exl2-70b',
    });
    expect(deploymentModelCache({ ...dep(), appType: 'radiance', vllmModel: '', radianceModel: 'Qwen/Qwen3-32B-FP8' })).toEqual({
      cache: 'radiance-model-cache',
      folder: 'qwen-qwen3-32b-fp8',
      model: 'Qwen/Qwen3-32B-FP8',
    });
    expect(deploymentModelCache({ ...dep(), appType: 'radiance', vllmModel: '', radianceModel: 'Qwen/Qwen3-32B-FP8', radianceCachePvc: 'rad-nvme' })).toEqual({
      cache: 'rad-nvme',
      folder: 'qwen-qwen3-32b-fp8',
      model: 'Qwen/Qwen3-32B-FP8',
    });
    expect(deploymentModelCache({ appType: 'odoo' })).toBeUndefined();
    expect(deploymentModelCache(dep({ vllmModel: '' }))).toBeUndefined();
    expect(deploymentModelCache({ appType: 'radiance', radianceModel: '   ' })).toBeUndefined();
  });

  it('collects only custom non-default cache folders from active deployments on the target machine', () => {
    const deployments = [
      dep({ id: 'a', vllmCachePvc: 'vllm-model-cache' }),
      dep({ id: 'b', vllmCachePvc: 'custom-nvme' }),
      dep({ id: 'c', appType: 'tabbyapi', tabbyModel: 'org/m', tabbyCachePvc: 'custom-nvme' }),
      dep({ id: 'r1', appType: 'radiance', vllmModel: '', radianceModel: 'Qwen/Qwen3-32B-FP8', radianceCachePvc: 'radiance-model-cache' }),
      dep({ id: 'r2', appType: 'radiance', vllmModel: '', radianceModel: 'Qwen/Qwen3-32B-FP8', radianceCachePvc: 'rad-nvme' }),
      dep({ id: 'd', vllmCachePvc: 'gone-cache', goneFromCluster: '2026-12-15T00:00:00Z' }),
      dep({ id: 'e', clusterId: 'machine-other', vllmCachePvc: 'other-cache' }),
    ];
    expect(extraCachesOnMachine(deployments, 'desk')).toEqual(['custom-nvme', 'rad-nvme']);
  });

  it('finds active apps using a given model on a machine, optionally excluding one app', () => {
    const deployments = [
      dep({ id: 'd1', name: 'qwen-a' }),
      dep({ id: 'd2', name: 'qwen-b' }),
      dep({ id: 'd3', name: 'qwen-gone', goneFromCluster: '2026-12-15T00:00:00Z' }),
      dep({ id: 'd4', name: 'other-box', clusterId: 'machine-other' }),
      dep({ id: 'd5', name: 'rad-qwen', appType: 'radiance', vllmModel: '', radianceModel: 'Qwen/Qwen3-32B-FP8' }),
      dep({ id: 'd6', name: 'rad-iq2', appType: 'radiance', vllmModel: '', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceFile: 'qwen3.8-27b-iq2r-v4.rad' }),
      dep({ id: 'd7', name: 'rad-iq4', appType: 'radiance', vllmModel: '', radianceModel: 'StillDeadcode/qwen3.8-27b-iqr-v4', radianceFile: 'qwen3.8-27b-iq4r-v4.rad' }),
    ];
    expect(appsUsingModel(deployments, 'desk', 'radiance-model-cache', 'stilldeadcode-qwen3-8-27b-iqr-v4-qwen3-8-27b-iq2r-v4-rad')).toEqual([
      { id: 'd6', name: 'rad-iq2', appType: 'radiance', model: 'StillDeadcode/qwen3.8-27b-iqr-v4' },
    ]);
    expect(appsUsingModel(deployments, 'desk', 'vllm-model-cache', 'amd-qwen3-8-27b-quark-awq-mxfp4')).toEqual([
      { id: 'd1', name: 'qwen-a', appType: 'vllm', model: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4' },
      { id: 'd2', name: 'qwen-b', appType: 'vllm', model: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4' },
    ]);
    expect(appsUsingModel(deployments, 'desk', 'vllm-model-cache', 'amd-qwen3-8-27b-quark-awq-mxfp4', 'd1')).toEqual([
      { id: 'd2', name: 'qwen-b', appType: 'vllm', model: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4' },
    ]);
    expect(appsUsingModel(deployments, 'desk', 'radiance-model-cache', 'qwen-qwen3-32b-fp8')).toEqual([
      { id: 'd5', name: 'rad-qwen', appType: 'radiance', model: 'Qwen/Qwen3-32B-FP8' },
    ]);
  });

  it('annotates downloaded models with matching deployments and sums totalBytes', () => {
    const list = annotateDownloadedModels([
      { cache: 'vllm-model-cache', folder: 'amd-qwen3-8-27b-quark-awq-mxfp4', sizeBytes: 19_000, complete: true, modifiedAt: '2026-12-15T17:41:47Z' },
      { cache: 'vllm-model-cache', folder: 'qwen-qwen2-5-0-5b', sizeBytes: 1_000, complete: false },
    ], [dep({ id: 'd1', name: 'qwen-main' })], 'desk');
    expect(list).toEqual({
      totalBytes: 20_000,
      models: [
        {
          cache: 'vllm-model-cache',
          folder: 'amd-qwen3-8-27b-quark-awq-mxfp4',
          sizeBytes: 19_000,
          complete: true,
          modifiedAt: '2026-12-15T17:41:47Z',
          usedBy: [{ id: 'd1', name: 'qwen-main', appType: 'vllm', model: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4' }],
        },
        {
          cache: 'vllm-model-cache',
          folder: 'qwen-qwen2-5-0-5b',
          sizeBytes: 1_000,
          complete: false,
          usedBy: [],
        },
      ],
    });
  });

  it('validates wire answers from the machine agent strictly', () => {
    expect(parsedModelsListAnswer({
      ok: true,
      models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 128, complete: true }],
    })).toEqual({
      ok: true,
      models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 128, complete: true }],
    });
    expect(parsedModelsListAnswer({ ok: false, error: 'permission denied' })).toEqual({ ok: false, error: 'permission denied' });
    expect(parsedModelsListAnswer(null)).toMatchObject({ ok: false });
    expect(parsedModelsListAnswer({ ok: true, models: 'bad' })).toMatchObject({ ok: false });

    expect(parsedModelRemoveAnswer({ ok: true, removed: true })).toEqual({ ok: true, removed: true });
    expect(parsedModelRemoveAnswer({ ok: false, error: 'not found' })).toEqual({ ok: false, error: 'not found' });
    expect(parsedModelRemoveAnswer(undefined)).toMatchObject({ ok: false });
  });
});
