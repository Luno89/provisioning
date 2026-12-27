import { describe, expect, it } from 'vitest';
import type { GpuWithoutDriver, MachineGpu } from '@koala/engine-core';
import { advertisedGpus, gpuAskOf, gpuChangeRefusal, gpuDeployRefusal, gpuPluginState, gpuVendorsOf, gpuWantsOf, runtimeRefused } from './cluster-gpus.js';

const RTX: MachineGpu = { vendor: 'nvidia', model: 'NVIDIA GeForce RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true };
const R9700: MachineGpu = { vendor: 'amd', model: 'AMD Radeon AI PRO R9700', memoryMiB: 32624, resource: 'amd.com/gpu-ai-pro-r9700', count: 1, runtime: true };
const XTX: MachineGpu = { vendor: 'amd', model: 'AMD Radeon RX 7900 XTX', memoryMiB: 24560, resource: 'amd.com/gpu-rx-7900-xtx', count: 2, runtime: true };
const desk = (extra: Partial<{ gpus: MachineGpu[]; gpuProblems: string[]; gpusWithoutDriver: GpuWithoutDriver[] }> = {}) => ({ name: 'desk', machineId: 'desk', gpus: [RTX], gpuProblems: [], ...extra });
const DEPLOYING = { machine: 'desk', again: 'deploy again' };

describe('the GPUs a machine\'s setup readies', () => {
  it('are the cards pods can be given, counted together per vendor and resource, leaving out a card without NVIDIA\'s CDI support or a resource', () => {
    const A2000: MachineGpu = { vendor: 'nvidia', model: 'NVIDIA RTX A2000', memoryMiB: 6138, resource: 'nvidia.com/gpu', count: 1, runtime: true };
    const bare: MachineGpu = { vendor: 'nvidia', model: 'NVIDIA T4', memoryMiB: 15360, resource: 'nvidia.com/gpu', count: 1, runtime: false };
    const { resource: _unnamed, ...old } = XTX;
    expect(gpuWantsOf([RTX, A2000, R9700, XTX, bare, old])).toEqual([
      { vendor: 'nvidia', resource: 'nvidia.com/gpu', count: 3 },
      { vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700', count: 1 },
      { vendor: 'amd', resource: 'amd.com/gpu-rx-7900-xtx', count: 2 },
    ]);
    expect(gpuWantsOf([])).toEqual([]);
  });
});

describe('the GPU vendors a model server runs on', () => {
  it('is NVIDIA and AMD for vLLM, NVIDIA alone for TabbyAPI, AMD alone for Radiance, and none for an app that runs on no GPU', () => {
    expect(gpuVendorsOf('vllm')).toEqual(['nvidia', 'amd']);
    expect(gpuVendorsOf('tabbyapi')).toEqual(['nvidia']);
    expect(gpuVendorsOf('radiance')).toEqual(['amd']);
    expect(gpuVendorsOf('odoo')).toEqual([]);
  });

  it('is either for Immich, whose photo recognition has an image for each', () => {
    expect(gpuVendorsOf('immich')).toEqual(['nvidia', 'amd']);
  });
});

describe('the GPUs an app asks for', () => {
  it('is the count the request names, 1 or more, and is refused when a GPU app names none or 0', () => {
    expect(gpuAskOf('vllm', { vllmGpuCount: 2, vllmGpuVendor: 'nvidia' })).toEqual({ count: 2, vendor: 'nvidia', appType: 'vllm' });
    expect(gpuAskOf('vllm', { vllmGpuCount: '1' })).toEqual({ count: 1, appType: 'vllm' });
    expect(gpuAskOf('tabbyapi', { tabbyGpuCount: 2 })).toEqual({ count: 2, vendor: 'nvidia', appType: 'tabbyapi' });
    expect(gpuAskOf('vllm', { vllmGpuCount: 0 })).toEqual({ problem: 'Say how many GPUs vLLM uses: 1 or more. Koala runs no model on CPU.' });
    expect(gpuAskOf('tabbyapi', { tabbyGpuCount: 0 })).toEqual({ problem: 'Say how many GPUs TabbyAPI uses: 1 or more. Koala runs no model on CPU.' });
    expect(gpuAskOf('odoo', {})).toBeUndefined();
    expect(gpuAskOf('vllm', {})).toEqual({ problem: 'Say how many GPUs vLLM uses: 1 or more. Koala runs no model on CPU.' });
    expect(gpuAskOf('tabbyapi', { tabbyGpuCount: 'many' })).toEqual({ problem: 'Say how many GPUs TabbyAPI uses: 1 or more. Koala runs no model on CPU.' });
  });

  it('is one of the vendor picked for Immich, none when it is left on the CPU, and a pick Koala does not know is refused rather than read as the CPU', () => {
    expect(gpuAskOf('immich', { immichGpu: 'amd' })).toEqual({ count: 1, vendor: 'amd', appType: 'immich' });
    expect(gpuAskOf('immich', { immichGpu: 'none' })).toBeUndefined();
    expect(gpuAskOf('immich', {})).toBeUndefined();
    expect(gpuAskOf('immich', { immichGpu: 'intel' })).toEqual({ problem: 'Say where Immich runs its photo recognition: none for the CPU, or nvidia or amd for one of the machine\'s GPUs.' });
    expect(gpuAskOf('immich', { immichGpu: '' })).toEqual({ problem: 'Say where Immich runs its photo recognition: none for the CPU, or nvidia or amd for one of the machine\'s GPUs.' });
  });
});

describe('a deploy that asks for GPUs, against what the machine says it has', () => {
  it('goes ahead on the vendor the machine has when the request names none, or the one it names', () => {
    expect(gpuDeployRefusal(desk(), { count: 2 })).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
    expect(gpuDeployRefusal(desk(), { count: 1, vendor: 'nvidia' })).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
  });

  it('asks for the resource the device plugin offers the machine\'s cards under, the product\'s own for AMD, so the processor\'s integrated GPU is never what a pod is given', () => {
    expect(gpuDeployRefusal(desk({ gpus: [R9700] }), { count: 1, vendor: 'amd' })).toEqual({ vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700' });
    expect(gpuDeployRefusal(desk({ gpus: [R9700, XTX] }), { count: 2, vendor: 'amd' })).toEqual({ vendor: 'amd', resource: 'amd.com/gpu-rx-7900-xtx' });
    expect(gpuDeployRefusal(desk({ gpus: [R9700, XTX] }), { count: 3, vendor: 'amd' }))
      .toEqual({ refused: 'This app asks for 3 AMD GPUs, and desk\'s AMD GPUs are of different products, 1 × AMD Radeon AI PRO R9700 and 2 × AMD Radeon RX 7900 XTX, and one app is given cards of one product. Ask for 2 or fewer.' });
  });

  it('is refused on a machine with none of the GPUs the app runs on, naming the model server that runs on the GPUs it has', () => {
    const ask = gpuAskOf('tabbyapi', { tabbyGpuCount: 1 });
    expect(ask).toEqual({ count: 1, vendor: 'nvidia', appType: 'tabbyapi' });
    expect(gpuDeployRefusal(desk({ gpus: [R9700] }), ask as { count: number; vendor: 'nvidia'; appType: string }))
      .toEqual({ refused: 'This app asks for 1 NVIDIA GPU, and desk has no NVIDIA GPU (it has 1 × AMD Radeon AI PRO R9700). vLLM runs on its AMD GPU: deploy it instead; Radiance runs on its AMD GPU: deploy it instead, or pick another machine that has an NVIDIA GPU.' });
  });

  it('refuses Radiance on a machine with only NVIDIA GPUs, naming the model servers that run on them', () => {
    const ask = gpuAskOf('radiance', { radianceGpuCount: 1 });
    expect(ask).toEqual({ count: 1, vendor: 'amd', appType: 'radiance' });
    expect(gpuDeployRefusal(desk(), ask as { count: number; vendor: 'amd'; appType: string }))
      .toEqual({ refused: 'This app asks for 1 AMD GPU, and desk has no AMD GPU (it has 2 × NVIDIA GeForce RTX 3090). vLLM runs on its NVIDIA GPUs: deploy it instead; TabbyAPI runs on its NVIDIA GPUs: deploy it instead, or pick another machine that has an AMD GPU.' });
    expect(gpuDeployRefusal(desk({ gpus: [R9700] }), ask as { count: number; vendor: 'amd'; appType: string })).toEqual({ vendor: 'amd', resource: 'amd.com/gpu-ai-pro-r9700' });
  });

  it('never offers a model server in place of Immich, nor Immich in place of a model server', () => {
    expect(gpuDeployRefusal(desk(), { count: 1, vendor: 'amd', appType: 'immich' }))
      .toEqual({ refused: 'This app asks for 1 AMD GPU, and desk has no AMD GPU (it has 2 × NVIDIA GeForce RTX 3090). Pick another machine that has one.' });
    const model = gpuDeployRefusal(desk(), { count: 1, vendor: 'amd', appType: 'radiance' });
    expect(model).toHaveProperty('refused');
    expect(JSON.stringify(model)).not.toContain('Immich');
  });

  it('is refused until a machine whose agent is from before GPUs carried their resource says it', () => {
    const { resource: _resource, ...old } = R9700;
    expect(gpuDeployRefusal(desk({ gpus: [old] }), { count: 1, vendor: 'amd' }))
      .toEqual({ refused: 'This app asks for 1 AMD GPU, and desk\'s agent is from before a machine said which resource its GPUs are offered to pods under. It updates itself while the machine is idle; deploy again once it has.' });
  });

  it('is refused with what to do: a machine that sees no GPU, its driver broken, no toolkit, too few, the wrong vendor, two vendors and none named', () => {
    expect(gpuDeployRefusal(desk({ gpus: [] }), { count: 1 })).toEqual({ refused: 'This app asks for 1 GPU, and desk shows none: no NVIDIA or AMD GPU answers there, so apps there cannot be given one.' });
    expect(gpuDeployRefusal(desk({ gpus: [], gpuProblems: ['nvidia-smi is installed but does not answer, so the NVIDIA driver needs fixing: no devices'] }), { count: 1 }))
      .toEqual({ refused: 'This app asks for 1 GPU, and desk shows none: nvidia-smi is installed but does not answer, so the NVIDIA driver needs fixing: no devices.' });
    expect(gpuDeployRefusal(desk({ gpus: [{ ...RTX, runtime: false }] }), { count: 1 }))
      .toEqual({ refused: 'This app asks for 1 NVIDIA GPU. desk has 2 NVIDIA GPUs, and pods there cannot be given them yet: NVIDIA\'s CDI support is not installed. Run the command from My Machines again on it, which offers to install it (the NVIDIA Container Toolkit).' });
    expect(gpuDeployRefusal(desk(), { count: 3 })).toEqual({ refused: 'This app asks for 3 NVIDIA GPUs, and desk has 2 NVIDIA GPUs. Ask for 2 or fewer.' });
    expect(gpuDeployRefusal(desk(), { count: 1, vendor: 'amd' })).toEqual({ refused: 'This app asks for 1 AMD GPU, and desk has no AMD GPU (it has 2 × NVIDIA GeForce RTX 3090). Pick another machine that has one.' });
    const both = desk({ gpus: [RTX, { vendor: 'amd', model: 'AMD gfx1100', memoryMiB: 24560, count: 1, runtime: true }] });
    expect(gpuDeployRefusal(both, { count: 1 })).toEqual({ refused: 'This app asks for 1 GPU, and desk has NVIDIA and AMD GPUs: say which to use.' });
  });

  it('is refused saying the driver is not installed, when the cards of the vendor asked for are there without it', () => {
    const bare: GpuWithoutDriver = { vendor: 'nvidia', device: 'GA102 [GeForce RTX 3090]', count: 1 };
    expect(gpuDeployRefusal(desk({ gpus: [], gpusWithoutDriver: [bare] }), { count: 1 })).toEqual({ refused: 'This app asks for 1 GPU, and desk has 1 × NVIDIA GA102 [GeForce RTX 3090] whose driver is not installed.' });
    expect(gpuDeployRefusal(desk({ gpus: [], gpusWithoutDriver: [{ ...bare, count: 2 }] }), { count: 1, vendor: 'nvidia' })).toEqual({ refused: 'This app asks for 1 NVIDIA GPU, and desk has 2 × NVIDIA GA102 [GeForce RTX 3090] whose driver is not installed.' });
    const amd: MachineGpu = { vendor: 'amd', model: 'AMD gfx1100', memoryMiB: 24560, count: 1, runtime: true };
    expect(gpuDeployRefusal(desk({ gpus: [amd], gpusWithoutDriver: [bare] }), { count: 1, vendor: 'nvidia' })).toEqual({ refused: 'This app asks for 1 NVIDIA GPU, and desk has 1 × NVIDIA GA102 [GeForce RTX 3090] whose driver is not installed.' });
    expect(gpuDeployRefusal(desk({ gpusWithoutDriver: [bare] }), { count: 3 })).toEqual({ refused: 'This app asks for 3 NVIDIA GPUs, and desk has 2 NVIDIA GPUs, and 1 × NVIDIA GA102 [GeForce RTX 3090] whose driver is not installed. Ask for 2 or fewer.' });
    expect(gpuDeployRefusal(desk({ gpusWithoutDriver: [bare] }), { count: 2 })).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
  });

  it('is refused on a cluster that is not a machine\'s, and on a machine whose agent has not said which GPUs it has', () => {
    expect(gpuDeployRefusal({ name: 'desk', gpus: [RTX], gpuProblems: [] }, { count: 1 })).toEqual({ refused: 'This app asks for 1 GPU, and only a machine\'s own cluster runs apps on GPUs; desk is not one. Pick one of your machines that has them.' });
    expect(gpuDeployRefusal({ name: 'desk', machineId: 'desk' }, { count: 1 })).toEqual({ refused: 'This app asks for 1 GPU, and desk has not said which GPUs it has: its agent is from before GPUs were reported, or it has not connected since. Once it connects with a current agent, it says.' });
  });
});

describe('an app\'s settings that change the GPUs it runs on', () => {
  const desk = { name: 'desk', machineId: 'desk', gpus: [{ vendor: 'nvidia' as const, model: 'RTX 3090', memoryMiB: 24576, resource: 'nvidia.com/gpu', count: 2, runtime: true }] };

  it('are decided as a deploy is, against what the machine reports, and leave other settings alone', () => {
    expect(gpuChangeRefusal({ appType: 'vllm', vllmGpuCount: 1 }, { vllmGpuCount: 2 }, desk)).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
    expect(gpuChangeRefusal({ appType: 'vllm', vllmGpuCount: 1 }, { vllmGpuCount: 4 }, desk)).toEqual({ refused: 'This app asks for 4 NVIDIA GPUs, and desk has 2 NVIDIA GPUs. Ask for 2 or fewer.' });
    expect(gpuChangeRefusal({ appType: 'tabbyapi', tabbyGpuCount: 1 }, { tabbyGpuCount: 0 }, desk)).toEqual({ refused: 'Say how many GPUs TabbyAPI uses: 1 or more. Koala runs no model on CPU.' });
    expect(gpuChangeRefusal({ appType: 'vllm', vllmGpuCount: 1, gpuResource: 'nvidia.com/gpu' }, { vllmModel: 'Qwen/Qwen3-8B' }, desk)).toBeUndefined();
    expect(gpuChangeRefusal({ appType: 'vllm', vllmGpuCount: 1 }, { vllmGpuCount: 2 }, undefined)).toEqual({ refused: 'This app asks for GPUs, and its cluster is not known here.' });
  });

  it('give Immich the GPU picked, refuse one the machine cannot give, and give its GPU back when the CPU is picked', () => {
    const onCpu = { appType: 'immich', immichGpu: 'none' };
    const onGpu = { appType: 'immich', immichGpu: 'nvidia', gpuResource: 'nvidia.com/gpu' };
    expect(gpuChangeRefusal(onCpu, { immichGpu: 'nvidia' }, desk)).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
    expect(gpuChangeRefusal(onCpu, { immichGpu: 'amd' }, desk)).toEqual({ refused: 'This app asks for 1 AMD GPU, and desk has no AMD GPU (it has 2 × RTX 3090). Pick another machine that has one.' });
    expect(gpuChangeRefusal(onGpu, { immichGpu: 'none' }, desk)).toBe('none');
    expect(gpuChangeRefusal(onGpu, { webTag: 'x' }, desk)).toBeUndefined();
    expect(gpuChangeRefusal(onCpu, { webTag: 'x' }, undefined)).toBeUndefined();
  });

  it('decide the resource of an app deployed before deploys recorded one, whatever else changes, so its stack is applied again asking for it', () => {
    expect(gpuChangeRefusal({ appType: 'vllm', vllmGpuCount: 1 }, { vllmModel: 'Qwen/Qwen3-8B' }, desk)).toEqual({ vendor: 'nvidia', resource: 'nvidia.com/gpu' });
  });
});

describe('a machine\'s GPUs, readied', () => {
  const nodes = (allocatable: Record<string, string>) => ({ items: [{ status: { allocatable } }] });

  it('counts what the node advertises', () => {
    expect(advertisedGpus(nodes({ 'nvidia.com/gpu': '2', cpu: '16' }), 'nvidia.com/gpu')).toBe(2);
    expect(advertisedGpus(nodes({ cpu: '16' }), 'nvidia.com/gpu')).toBe(0);
    expect(advertisedGpus('nonsense', 'nvidia.com/gpu')).toBe(0);
  });

  it('is ready only once the plugin runs its new spec and the node advertises what the app asks, and fails with what to do when it cannot run', () => {
    expect(gpuPluginState({ vendor: 'nvidia', resource: 'nvidia.com/gpu', count: 2 }, 2, { state: 'done' }, DEPLOYING)).toEqual({ state: 'ready' });
    expect(gpuPluginState({ vendor: 'nvidia', resource: 'nvidia.com/gpu', count: 2 }, 2, { state: 'rolling', waiting: 'daemonset/nvidia-device-plugin-daemonset has 0 of 1 updated' }, DEPLOYING))
      .toEqual({ state: 'waiting', reason: 'the NVIDIA device plugin is not running its new spec yet: daemonset/nvidia-device-plugin-daemonset has 0 of 1 updated' });
    expect(gpuPluginState({ vendor: 'nvidia', resource: 'nvidia.com/gpu', count: 2 }, 0, { state: 'done' }, DEPLOYING)).toEqual({ state: 'waiting', reason: 'the node advertises 0 of the 2 NVIDIA GPUs asked for so far, as nvidia.com/gpu' });
    expect(gpuPluginState({ vendor: 'nvidia', resource: 'nvidia.com/gpu', count: 2 }, 2, { state: 'hopeless', reason: 'failed to get sandbox runtime: no runtime for "nvidia" is configured' }, DEPLOYING))
      .toEqual({ state: 'failed', reason: 'the NVIDIA device plugin cannot run on desk: failed to get sandbox runtime: no runtime for "nvidia" is configured. Run the command from My Machines again on it, which offers to install NVIDIA\'s CDI support (the NVIDIA Container Toolkit), restart k3s there once it is installed, then deploy again.' });
  });

  describe('what it says to do when the plugin cannot run, which follows what stopped it', () => {
    const amd = { vendor: 'amd' as const, resource: 'amd.com/gpu', count: 1 };
    const nvidia = { vendor: 'nvidia' as const, resource: 'nvidia.com/gpu', count: 1 };
    const crashed = (reason = 'p: CrashLoopBackOff, on 3 tries') => ({ state: 'hopeless' as const, reason });
    const failing = (want: typeof amd | typeof nvidia, why: string, pods: unknown[] = [], reason?: string) => {
      const state = gpuPluginState(want, 0, crashed(reason), DEPLOYING, why, pods);
      return state.state === 'failed' ? state.reason.split('\n')[0] : state.state;
    };
    const pulling = (image: string) => [{ metadata: { name: 'p' }, status: { containerStatuses: [{ name: 'plugin', image, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image' } } }] } }];
    const LOG = 'p waits in CrashLoopBackOff; it last ended with exit code 2 (Error)\nthe end of its log before it last ended:\n';

    it('says the pinned image could not be pulled, and from where', () => {
      expect(failing(amd, '', pulling('docker.io/rocm/k8s-device-plugin:1.31.0.6'), 'p: ImagePullBackOff'))
        .toBe('the AMD device plugin cannot run on desk: p: ImagePullBackOff. Koala could not pull the plugin\'s pinned image docker.io/rocm/k8s-device-plugin:1.31.0.6 from docker.io: check that desk reaches docker.io, then deploy again.');
      expect(failing(nvidia, '', pulling('nvcr.io/nvidia/k8s-device-plugin:v0.17.0'), 'p: ErrImagePull')).toMatch(/pinned image nvcr\.io\/nvidia\/k8s-device-plugin:v0\.17\.0 from nvcr\.io: check that desk reaches nvcr\.io/);
      expect(failing(amd, '', pulling('rocm/k8s-device-plugin:1.31.0.6'), 'p: ErrImagePull')).toMatch(/pinned image rocm\/k8s-device-plugin:1\.31\.0\.6 from docker\.io:/);
    });

    it('gives the driver\'s advice only when a device of the driver\'s is missing', () => {
      expect(failing(amd, 'p waits in CrashLoopBackOff; it last ended with exit code 128 (StartError): error mounting "/dev/kfd": no such file or directory'))
        .toBe('the AMD device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries. Restart k3s on it once the AMD kernel driver is loaded.');
      expect(failing(amd, 'p was warned: FailedMount: hostPath /dev/dri is not a directory')).toMatch(/AMD kernel driver is loaded\.$/);
      expect(failing(nvidia, `${LOG}E1214 failed to initialize NVML: ERROR_LIBRARY_NOT_FOUND`)).toMatch(/install NVIDIA's CDI support .* then deploy again\.$/);
    });

    it('says the plugin itself crashed when its log ends in a Go panic, naming inotify when the panic does, and never gives the driver\'s advice', () => {
      const panic = `${LOG}panic: runtime error: invalid memory address or nil pointer dereference\n[signal SIGSEGV: segmentation violation code=0x1 addr=0x0 pc=0x4f2a]\ngoroutine 1 [running]:\ngithub.com/fsnotify/fsnotify.(*Watcher).Close(0x0)\n\t/go/pkg/mod/github.com/fsnotify/fsnotify@v1.4.9/inotify.go:94 +0x1c\nmain.main()\n\t/go/src/k8s-device-plugin/cmd/main.go:71 +0x3a0 /dev/kfd`;
      expect(failing(amd, panic)).toBe('the AMD device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries. The AMD device plugin itself crashed: its log, below, ends in a Go panic, a fault of the plugin and not of the driver. The panic names inotify: desk may have used up its inotify instances; raise fs.inotify.max_user_instances there (sysctl), then deploy again.');
      expect(failing(nvidia, `${LOG}panic: assignment to entry in nil map\ngoroutine 7 [running]:`)).toBe('the NVIDIA device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries. The NVIDIA device plugin itself crashed: its log, below, ends in a Go panic, a fault of the plugin and not of the driver.');
    });

    it('points at the log a crash left when nothing else says why', () => {
      expect(failing(amd, `${LOG}F1214 flag provided but not defined: -pulse`)).toBe('the AMD device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries. The AMD device plugin itself crashed: the end of its log, below, says why.');
    });

    it('gives no advice it has no ground for, saying only what it could read', () => {
      expect(failing(nvidia, 'p waits in CrashLoopBackOff: back-off restarting failed container')).toBe('the NVIDIA device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries. What Koala could read of it is below.');
      expect(failing(nvidia, '')).toBe('the NVIDIA device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries.');
    });
  });

  it('says under its waiting or failing line why the plugin\'s pod is not available', () => {
    const why = 'p waits in CrashLoopBackOff; it last ended with exit code 128 (StartError): no /dev/kfd';
    expect(gpuPluginState({ vendor: 'amd', resource: 'amd.com/gpu', count: 1 }, 0, { state: 'rolling', waiting: 'daemonset/amdgpu-device-plugin-daemonset has 0 of 1 available' }, DEPLOYING, why))
      .toEqual({ state: 'waiting', reason: `the AMD device plugin is not running its new spec yet: daemonset/amdgpu-device-plugin-daemonset has 0 of 1 available\n${why}` });
    expect(gpuPluginState({ vendor: 'amd', resource: 'amd.com/gpu', count: 1 }, 0, { state: 'hopeless', reason: 'p: CrashLoopBackOff, on 3 tries' }, DEPLOYING, why))
      .toEqual({ state: 'failed', reason: `the AMD device plugin cannot run on desk: p: CrashLoopBackOff, on 3 tries. Restart k3s on it once the AMD kernel driver is loaded.\n${why}` });
    expect(gpuPluginState({ vendor: 'amd', resource: 'amd.com/gpu', count: 1 }, 0, { state: 'done' }, DEPLOYING, ''))
      .toEqual({ state: 'waiting', reason: 'the node advertises 0 of the 1 AMD GPU asked for so far, as amd.com/gpu' });
  });

  it('reads a pod sandbox the runtime refused for want of the NVIDIA runtime, and nothing else', () => {
    const event = (reason: string, message: string) => ({ items: [{ reason, message }] });
    expect(runtimeRefused(event('FailedCreatePodSandBox', 'failed to get sandbox runtime: no runtime for "nvidia" is configured'))).toBe('failed to get sandbox runtime: no runtime for "nvidia" is configured');
    expect(runtimeRefused(event('BackOff', 'Back-off restarting failed container'))).toBeUndefined();
    expect(runtimeRefused('nonsense')).toBeUndefined();
  });
});
