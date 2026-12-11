import { describe, it, expect } from 'vitest';
import { assessWorkload, podTroubles, reconciledStatus } from './workload-health.js';

const pods = (...containers: object[][]) => ({
  items: containers.map((cs, i) => ({
    metadata: { name: `pod-${i}` },
    status: { phase: 'Running', containerStatuses: cs },
  })),
});

const ok = { ready: true, restartCount: 0, state: {} };

describe('a workload that is fine', () => {
  it('is healthy when every container is ready', () => {
    expect(assessWorkload(pods([ok], [ok])).health).toBe('healthy');
  });

  it('ignores a completed job pod', () => {
    const list = { items: [{ metadata: { name: 'job' }, status: { phase: 'Succeeded' } }, ...pods([ok]).items] };
    expect(assessWorkload(list).health).toBe('healthy');
  });
});

describe('a workload that is still coming up', () => {
  it('calls an unready container starting, not failed', () => {
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, state: { waiting: { reason: 'ContainerCreating' } } }])).health)
      .toBe('starting');
  });

  it('treats an empty namespace as starting rather than broken', () => {
    expect(assessWorkload({ items: [] }).health).toBe('starting');
  });

  it('tolerates a pod scheduled with no container status yet', () => {
    expect(assessWorkload({ items: [{ metadata: { name: 'p' }, status: { phase: 'Pending' } }] }).health).toBe('starting');
  });

  it('does not condemn a container that has restarted once', () => {
    expect(assessWorkload(pods([{ ready: false, restartCount: 1, state: {} }])).health).toBe('starting');
  });
});

describe('a workload that has settled into failing', () => {
  it('catches CrashLoopBackOff, which is the case that was invisible', () => {
    const r = assessWorkload(pods([{ ready: false, restartCount: 4, state: { waiting: { reason: 'CrashLoopBackOff' } } }]));

    expect(r.health).toBe('unhealthy');
    expect(r.reason).toContain('CrashLoopBackOff');
  });

  it('catches a container its runtime cannot create, naming the runtime\'s reason, which was waited on forever', () => {
    const message = 'failed to create containerd container: mount source "/data/missing" does not exist';
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, state: { waiting: { reason: 'CreateContainerError', message } } }]))).toEqual({
      health: 'unhealthy',
      reason: `pod-0: CreateContainerError: ${message}`,
    });
  });

  it('catches an image that cannot be pulled', () => {
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, state: { waiting: { reason: 'ImagePullBackOff' } } }])).health)
      .toBe('unhealthy');
  });

  it('names the image that cannot be pulled and the registry\'s reason, so a digest gone upstream reads as one', () => {
    const image = 'docker.io/vllm/vllm-openai:v0.32.0@sha256:befccf0e7e40';
    const message = `failed to pull and unpack image "${image}": failed to resolve reference "${image}": not found`;
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, image, state: { waiting: { reason: 'ErrImagePull', message } } }]))).toEqual({
      health: 'unhealthy',
      reason: `pod-0: ErrImagePull, its image ${image} could not be pulled: ${message}`,
    });
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, image, state: { waiting: { reason: 'ImagePullBackOff', message: `Back-off pulling image "${image}"` } } }])).reason)
      .toBe(`pod-0: ImagePullBackOff, its image ${image} could not be pulled: Back-off pulling image "${image}"`);
  });

  it('waits on a pull the kubelet held back by its own pull limit, which it tries again, while its back-off says so', () => {
    const image = 'docker.io/coredns/coredns:1.14.2';
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, image, state: { waiting: { reason: 'ErrImagePull', message: 'pull QPS exceeded' } } }]))).toEqual({ health: 'starting', reason: `pod-0: its image ${image} waits on the kubelet's own pull limit: pull QPS exceeded` });
    expect(assessWorkload(pods([{ ready: false, restartCount: 0, image, state: { waiting: { reason: 'ImagePullBackOff', message: `Back-off pulling image "${image}": ErrImagePull: pull QPS exceeded` } } }])).health).toBe('starting');
  });

  it('catches an init container that cannot pull its image or keeps crashing, which held its pod at Init forever', () => {
    const initWaiting = (reason: string) => ({ items: [{ metadata: { name: 'backend-new' }, status: {
      phase: 'Pending',
      initContainerStatuses: [{ name: 'temporal-keys', ready: false, restartCount: 0, state: { waiting: { reason } } }],
      containerStatuses: [{ name: 'backend', ready: false, restartCount: 0, state: { waiting: { reason: 'PodInitializing' } } }],
    } }] });
    expect(assessWorkload(initWaiting('ImagePullBackOff'))).toEqual({ health: 'unhealthy', reason: 'backend-new (init container temporal-keys): ImagePullBackOff' });
    expect(assessWorkload(initWaiting('CrashLoopBackOff')).health).toBe('unhealthy');
    expect(assessWorkload(initWaiting('PodInitializing')).health).toBe('starting');
  });

  it('passes an init container that finished', () => {
    const done = { items: [{ metadata: { name: 'backend' }, status: {
      phase: 'Running',
      initContainerStatuses: [{ name: 'temporal-keys', ready: true, restartCount: 0, state: { terminated: { reason: 'Completed', exitCode: 0 } } }],
      containerStatuses: [ok],
    } }] };
    expect(assessWorkload(done).health).toBe('healthy');
  });

  it('catches repeated restarts before Kubernetes says CrashLoopBackOff', () => {
    const now = Date.parse('2026-10-18T12:00:00Z');
    const r = assessWorkload(pods([{ ready: false, restartCount: 3, state: {}, lastState: { terminated: { finishedAt: '2026-10-18T11:50:00Z' } } }]), now);

    expect(r.health).toBe('unhealthy');
    expect(r.reason).toMatch(/restarted 3 times/);
  });

  it('does not hold restarts from long ago against a busy server that is only not ready now', () => {
    const now = Date.parse('2026-10-18T12:00:00Z');
    const busy = { ready: false, restartCount: 3, state: { running: {} }, lastState: { terminated: { finishedAt: '2026-10-18T08:22:53Z' } } };

    expect(assessWorkload(pods([busy]), now).health).toBe('starting');
    expect(assessWorkload(pods([{ ...busy, ready: true }]), now).health).toBe('healthy');
  });

  it('ignores a pod that failed and was replaced, so the workload can be healthy again', () => {
    const r = assessWorkload({
      items: [
        { metadata: { name: 'tabby-old' }, status: { phase: 'Failed', containerStatuses: [{ ready: false, restartCount: 0, state: { terminated: { reason: 'Unknown', exitCode: 255 } } }] } },
        { metadata: { name: 'tabby' }, status: { phase: 'Running', containerStatuses: [ok] } },
      ],
    });

    expect(r.health).toBe('healthy');
  });

  it('says which pod, because a namespace can hold several', () => {
    const r = assessWorkload(pods([ok], [{ ready: false, restartCount: 5, state: { waiting: { reason: 'CrashLoopBackOff' } } }]));
    expect(r.reason).toContain('pod-1');
  });

  it('names each container distinctly when a pod has more than one', () => {
    const crashing = (name: string) => ({ name, ready: false, restartCount: 2, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { finishedAt: '2026-10-18T11:50:00Z' } } });
    const list = { items: [{ metadata: { name: 'app-0' }, status: { phase: 'Running', containerStatuses: [crashing('app'), crashing('vpn-sidecar')] } }] };
    expect(podTroubles(list.items).map((trouble) => trouble.kind === 'crashing' ? trouble.name : trouble.reason)).toEqual(['app-0/app', 'app-0/vpn-sidecar']);
    expect(assessWorkload(list).reason).toBe('app-0/app: CrashLoopBackOff');
  });
});

describe('a namespace with nothing long-running in it', () => {
  it('does not call a finished Job a healthy workload', () => {
    const r = assessWorkload({ items: [{ metadata: { name: 'migrate' }, status: { phase: 'Succeeded' } }] });
    expect(r.health).toBe('starting');
  });

  it('still judges a real pod sitting alongside a finished Job', () => {
    const r = assessWorkload({ items: [
      { metadata: { name: 'migrate' }, status: { phase: 'Succeeded' } },
      { metadata: { name: 'web' }, status: { phase: 'Running', containerStatuses: [{ ready: true, restartCount: 0 }] } },
    ] });
    expect(r.health).toBe('healthy');
  });
});

describe('what the record should say', () => {
  it('marks a settled failure unhealthy, not failed', () => {
    expect(reconciledStatus('running', 'unhealthy')).toBe('unhealthy');
  });

  it('lets a recovered workload go back to running', () => {
    expect(reconciledStatus('unhealthy', 'healthy')).toBe('running');
  });

  it('changes nothing while a workload is starting or unreadable', () => {
    expect(reconciledStatus('running', 'starting')).toBeUndefined();
    expect(reconciledStatus('running', 'unknown')).toBeUndefined();
  });

  it('never touches a deployment mid-flight', () => {
    expect(reconciledStatus('deploying', 'unhealthy')).toBeUndefined();
    expect(reconciledStatus('destroying', 'unhealthy')).toBeUndefined();
  });

  it('leaves a failed deploy failed, however the namespace looks', () => {
    expect(reconciledStatus('failed', 'healthy')).toBeUndefined();
    expect(reconciledStatus('failed', 'unhealthy')).toBeUndefined();
  });

  it('does not rewrite a status that already agrees', () => {
    expect(reconciledStatus('running', 'healthy')).toBeUndefined();
    expect(reconciledStatus('unhealthy', 'unhealthy')).toBeUndefined();
  });
});
