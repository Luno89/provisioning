import { describe, it, expect } from 'vitest';
import { assessWorkload, podTroubles, reconciledStatus, whyPodsWait } from './workload-health.js';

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

describe('why a pod that is not available waits', () => {
  const pod = (name: string, ready: boolean, containers: object[], init: object[] = []) => ({ metadata: { name, namespace: 'shop' }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: ready ? 'True' : 'False' }], containerStatuses: containers, initContainerStatuses: init } });
  const warning = (about: string, reason: string, message: string, at: string, type = 'Warning') => ({ type, reason, message, involvedObject: { kind: 'Pod', name: about }, lastTimestamp: at });

  it('says nothing of a pod that is ready', () => {
    expect(whyPodsWait([pod('fine', true, [{ name: 'c', ready: true, state: { running: {} } }])], [warning('fine', 'BackOff', 'old trouble', '2026-12-14T10:00:00Z')], '')).toEqual([]);
  });

  it('names each unready container\'s waiting reason and message and how it last ended, its whitespace folded', () => {
    expect(whyPodsWait([pod('p', false, [
      { name: 'main', ready: false, restartCount: 4, state: { waiting: { reason: 'CrashLoopBackOff', message: 'back-off 40s' } }, lastState: { terminated: { exitCode: 137, reason: 'OOMKilled', message: 'out of\n  memory' } } },
      { name: 'side', ready: true, state: { running: {} } },
    ])], [], '')).toEqual([
      { line: 'p/main waits in CrashLoopBackOff: back-off 40s; it last ended with exit code 137 (OOMKilled): out of memory', previous: { pod: 'p', namespace: 'shop', container: 'main', restarts: 4 } },
    ]);
  });

  it('counts a pod whose every container is ready as available, though it names no condition', () => {
    expect(whyPodsWait([{ metadata: { name: 'p', namespace: 'shop' }, status: { phase: 'Running', containerStatuses: [{ name: 'c', ready: true, state: { running: {} } }] } }], [warning('p', 'BackOff', 'old trouble', '2026-12-14T10:00:00Z')], '')).toEqual([]);
  });

  it('asks for no previous log of a container that never started, or one that has not ended yet', () => {
    expect(whyPodsWait([pod('p', false, [{ name: 'c', ready: false, restartCount: 1, state: { waiting: { reason: 'RunContainerError' } }, lastState: { terminated: { exitCode: 128, reason: 'StartError', message: 'no /dev/kfd' } } }])], [], ''))
      .toEqual([{ line: 'p waits in RunContainerError; it last ended with exit code 128 (StartError): no /dev/kfd' }]);
    expect(whyPodsWait([pod('p', false, [{ name: 'c', ready: false, restartCount: 0, state: { waiting: { reason: 'ContainerCreating' } } }])], [], ''))
      .toEqual([{ line: 'p waits in ContainerCreating' }]);
  });

  it('names an init container as one, and says how a container that has ended now ended', () => {
    expect(whyPodsWait([pod('p', false, [], [{ name: 'setup', ready: false, restartCount: 0, state: { terminated: { exitCode: 3, reason: 'Error' } } }])], [], ''))
      .toEqual([{ line: 'p (init container setup) ended with exit code 3 (Error)' }]);
  });

  it('gives the pod\'s newest warnings, three at most, each once, and none already said or about another pod', () => {
    const events = [
      warning('p', 'BackOff', 'Back-off restarting failed container', '2026-12-14T10:00:05Z'),
      warning('p', 'BackOff', 'Back-off   restarting failed container', '2026-12-14T10:00:04Z'),
      warning('p', 'Failed', 'Error: no /dev/kfd', '2026-12-14T10:00:03Z'),
      warning('p', 'FailedMount', 'hostPath /dev/kfd is not a character device', '2026-12-14T10:00:02Z'),
      warning('p', 'Unhealthy', 'Readiness probe failed', '2026-12-14T10:00:06Z'),
      warning('p', 'FailedScheduling', 'oldest of all', '2026-12-14T09:00:00Z'),
      warning('p', 'Pulled', 'Container image already present', '2026-12-14T10:00:07Z', 'Normal'),
      warning('q', 'BackOff', 'another pod', '2026-12-14T10:00:08Z'),
      warning('p', 'Sandbox', 'told by the rollout already', '2026-12-14T10:00:09Z'),
    ];
    expect(whyPodsWait([pod('p', false, [{ name: 'c', ready: false, restartCount: 1, state: { waiting: { reason: 'CrashLoopBackOff' } }, lastState: { terminated: { exitCode: 128, reason: 'StartError', message: 'no /dev/kfd' } } }])], events, 'the plugin: told by the rollout already'))
      .toEqual([
        { line: 'p waits in CrashLoopBackOff; it last ended with exit code 128 (StartError): no /dev/kfd' },
        { line: 'p was warned: Unhealthy: Readiness probe failed; BackOff: Back-off restarting failed container; FailedMount: hostPath /dev/kfd is not a character device' },
      ]);
  });

  it('leaves out a waiting message the rollout already said, and says the warnings of a pod that has no container yet', () => {
    const pending = { metadata: { name: 'p' }, status: { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'True' }] } };
    expect(whyPodsWait([pending], [warning('p', 'FailedMount', 'no such volume', '2026-12-14T10:00:00Z')], '')).toEqual([{ line: 'p was warned: FailedMount: no such volume' }]);
    expect(whyPodsWait([pod('p', false, [{ name: 'c', ready: false, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image "x"' } } }])], [], 'p: ImagePullBackOff, its image x could not be pulled: Back-off pulling image "x"')).toEqual([]);
    expect(whyPodsWait([pod('p', false, [{ name: 'c', ready: false, state: { waiting: { reason: 'ImagePullBackOff' } } }])], [], 'p: ImagePullBackOff')).toEqual([]);
  });

  it('says nothing of a pod whose work finished', () => {
    expect(whyPodsWait([{ metadata: { name: 'job-1', namespace: 'shop' }, status: { phase: 'Succeeded', containerStatuses: [{ name: 'c', ready: false, state: { terminated: { exitCode: 0, reason: 'Completed' } } }] } }], [], '')).toEqual([]);
  });

  it('reads nothing it cannot make sense of, nor a pod on its way out', () => {
    expect(whyPodsWait([null, 'nonsense', { metadata: { name: 'p', deletionTimestamp: '2026-12-14T10:00:00Z' }, status: {} }], [null, 'x'], '')).toEqual([]);
  });
});
