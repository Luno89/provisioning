import { describe, expect, it } from 'vitest';
import { definedFields, deployRequestOf, DeployRequestProblem, otherAppRefusal } from './deploy-request.js';

describe('a deploy that names an app the person already has', () => {
  const tabby = { name: 'qwen', appType: 'tabbyapi', tabbyModel: 'turboderp/qwen', tabbyRevision: '6.0bpw' };
  const rad = { name: 'mini', appType: 'radiance', radianceModel: 'StillDeadcode/minicpm', radianceFile: 'iq8r.rad' };

  it('is that app when it asks for the same weights, or names none', () => {
    expect(otherAppRefusal(tabby, { ...tabby, tabbyModel: ' turboderp/qwen ' }, 'desk')).toBeUndefined();
    expect(otherAppRefusal(rad, rad, 'desk')).toBeUndefined();
    expect(otherAppRefusal(tabby, { name: 'qwen' }, 'desk')).toBeUndefined();
    expect(otherAppRefusal({ name: 'shop', appType: 'wordpress' }, { appType: 'wordpress' }, 'desk')).toBeUndefined();
  });

  it('is another app when it asks for another revision or file of the same model', () => {
    expect(otherAppRefusal(tabby, { ...tabby, tabbyRevision: '4.0bpw' }, 'desk')).toBe('qwen on desk already runs turboderp/qwen (6.0bpw), and this asks for turboderp/qwen (4.0bpw): give the new app another name. Nothing was deployed.');
    expect(otherAppRefusal(tabby, { appType: 'tabbyapi', tabbyModel: 'turboderp/qwen' }, 'desk')).toContain('this asks for turboderp/qwen: give');
    expect(otherAppRefusal(rad, { ...rad, radianceFile: 'iq4r.rad' }, 'desk')).toContain('already runs StillDeadcode/minicpm (iq8r.rad), and this asks for StillDeadcode/minicpm (iq4r.rad)');
  });
});

describe('a deploy request read from what was sent', () => {
  it('keeps the fields a deployment has, by their kind, and leaves out the rest', () => {
    expect(deployRequestOf({
      name: 'shop', clusterId: 'c1', appType: 'vllm', strategy: 'native', vllmGpuCount: 2, vllmToolCallingEnabled: true,
      modules: [], storage: { data: '10Gi' }, palworldPlayers: '16',
    })).toEqual({ name: 'shop', clusterId: 'c1', appType: 'vllm', strategy: 'native', vllmGpuCount: 2, vllmToolCallingEnabled: true, storage: { data: '10Gi' } });
  });

  it('refuses modules to build into an app\'s image, since no cluster pulls from this computer\'s Docker, and says where they go', () => {
    for (const modules of [['sale'], 'sale']) {
      expect(() => deployRequestOf({ name: 'shop', appType: 'odoo', modules })).toThrow(new DeployRequestProblem('Koala builds no modules into an app\'s image, which no cluster it reaches could pull; release the modules through the project\'s repository instead'));
    }
  });

  it('reads the numbers a form sends as text as numbers, and an empty field as not given', () => {
    expect(deployRequestOf({ name: 'tabby', tabbyMaxSeqLen: '32768', vllmGpuMemUtil: '', vllmToolCallParser: '', tabbyReasoning: 'true' }))
      .toEqual({ name: 'tabby', tabbyMaxSeqLen: 32768, tabbyReasoning: true });
  });

  it('refuses a field of the wrong kind, saying which and what it should be', () => {
    expect(() => deployRequestOf({ vllmGpuCount: 'two' })).toThrow(DeployRequestProblem);
    expect(() => deployRequestOf({ vllmDtype: 'int3' })).toThrow(/vllmDtype should be one of auto, half/);
    expect(() => deployRequestOf({ storage: { data: 10 } })).toThrow(/storage should be names with text values/);
  });
});

describe('a model server\'s request', () => {
  it('takes its GPUs, vendor, token and image only in their own fields, refusing another app\'s image and database fields', () => {
    for (const appType of ['vllm', 'tabbyapi', 'radiance']) {
      for (const field of ['odooRepo', 'odooTag', 'pgRepo', 'pgTag', 'dbRepo', 'dbTag']) {
        expect(() => deployRequestOf({ appType, [field]: 'hf_secret' })).toThrow(new RegExp(`a model server takes no ${field}`));
      }
    }
    expect(deployRequestOf({ appType: 'vllm', vllmGpuCount: 1, vllmGpuVendor: 'amd', vllmHfToken: 'hf_secret' }))
      .toEqual({ appType: 'vllm', vllmGpuCount: 1, vllmGpuVendor: 'amd', vllmHfToken: 'hf_secret' });
    expect(deployRequestOf({ appType: 'radiance', radianceModel: 'Qwen/Qwen3-32B-AWQ', radianceGpuCount: '2', radianceMaxModelLen: '32768', radianceKvCacheDtype: 'i8', radianceMaxNumSeqs: '8' }))
      .toEqual({ appType: 'radiance', radianceModel: 'Qwen/Qwen3-32B-AWQ', radianceGpuCount: 2, radianceMaxModelLen: 32768, radianceKvCacheDtype: 'i8', radianceMaxNumSeqs: 8 });
    expect(() => deployRequestOf({ appType: 'radiance', radianceKvCacheDtype: 'fp8' })).toThrow(/radianceKvCacheDtype should be one of bf16, i8/);
    expect(deployRequestOf({ appType: 'wordpress', odooTag: '6.7-apache', pgTag: '11.4' })).toEqual({ appType: 'wordpress', odooTag: '6.7-apache', pgTag: '11.4' });
  });
});

describe('Immich\'s request', () => {
  it('takes the GPU picked for its photo recognition, or none for the CPU, and refuses any other by name', () => {
    for (const immichGpu of ['none', 'nvidia', 'amd']) expect(deployRequestOf({ appType: 'immich', immichGpu })).toEqual({ appType: 'immich', immichGpu });
    expect(() => deployRequestOf({ appType: 'immich', immichGpu: 'cuda' })).toThrow('immichGpu should be one of none, nvidia, amd, not "cuda"');
  });
});

describe('Odoo\'s request', () => {
  it('takes no image or chart of the person\'s, since Odoo runs the build Koala pins, and says where Odoo of their own goes', () => {
    for (const field of ['webRepo', 'webTag', 'odooRepo', 'odooTag', 'dbRepo', 'dbTag', 'pgRepo', 'pgTag']) {
      expect(() => deployRequestOf({ appType: 'odoo', name: 'shop', [field]: 'x' }), field).toThrow(`Odoo runs the build Koala pins, with its sign-in through Koala; Odoo with modules of your own is an Odoo project, so it takes no ${field}`);
    }
    expect(() => deployRequestOf({ appType: 'odoo', name: 'shop', strategy: 'helm' })).toThrow(/runs natively, never through a chart/);
    expect(deployRequestOf({ appType: 'odoo', name: 'shop', odooRepo: '', odooTag: '', strategy: 'native' })).toEqual({ appType: 'odoo', name: 'shop', strategy: 'native' });
  });
});

describe('definedFields', () => {
  it('leaves out what is undefined and keeps every other value', () => {
    expect(definedFields({ a: 'x', b: undefined, c: 0, d: '' })).toEqual({ a: 'x', c: 0, d: '' });
  });
});
