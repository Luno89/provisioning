import { describe, expect, it } from 'vitest';
import { pacedBy } from '@koala/engine-core/probed';
import { dockerUsage, type DockerAnswer } from './docker-usage.js';

const LEAVING = 'f'.repeat(64);
const VANISHED: DockerAnswer = { code: 1, stdout: '', stderr: `Error response from daemon: failed to retrieve container list: rw layer snapshot not found for container ${LEAVING}\n` };
const GONE: DockerAnswer = { code: 1, stdout: '', stderr: `Error response from daemon: No such container: ${LEAVING}\n` };
const movedAt = (path: string, asking = 'lstat'): DockerAnswer => ({ code: 1, stdout: '', stderr: `Error response from daemon: failed to retrieve container list: snapshotter.Usage failed for ${LEAVING}: ${asking} /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots/37344/fs${path}: no such file or directory\n` });
const RUNNING: DockerAnswer = { code: 0, stdout: 'running\n', stderr: '' };
const EXITED: DockerAnswer = { code: 0, stdout: 'exited\n', stderr: '' };
const TAKES: DockerAnswer = { code: 0, stdout: 'Images\t1GB\n', stderr: '' };
const atOnce = { pace: pacedBy(async () => undefined) };

function docker(usage: DockerAnswer[], container: DockerAnswer[] = []) {
  const asked: string[] = [];
  return {
    asked,
    ask: async (...args: string[]): Promise<DockerAnswer> => {
      asked.push(args.slice(0, 2).join(' '));
      const next = (args[0] === 'system' ? usage : container).shift();
      if (next === undefined) throw new Error(`docker ${args.join(' ')} was asked once too often`);
      return next;
    },
  };
}

describe('what Docker says takes its room', () => {
  it('is asked again when a container another program removes vanished while Docker listed it, whether it is on its way out or already gone', async () => {
    const { asked, ask } = docker([VANISHED, VANISHED, TAKES], [{ code: 0, stdout: 'removing\n', stderr: '' }, GONE]);
    expect(await dockerUsage(['--format', '{{.Type}}'], ask, atOnce)).toBe('Images\t1GB');
    expect(asked).toEqual(['system df', 'container inspect', 'system df', 'container inspect', 'system df']);
  });

  it('is given up on at once when that container stays without its files, which no later asking mends, naming it', async () => {
    const { asked, ask } = docker([VANISHED], [{ code: 0, stdout: 'dead\n', stderr: '' }]);
    await expect(dockerUsage([], ask, atOnce)).rejects.toThrow(`container ${LEAVING.slice(0, 12)} is dead and its files are gone, so Docker cannot list what takes its room until it is removed`);
    expect(asked).toEqual(['system df', 'container inspect']);
  });

  it('is asked again when a file in a running container went away while Docker measured it, in either way Docker says so and however often, the same file too', async () => {
    const { asked, ask } = docker([movedAt('/run/pods/a'), movedAt('/run/pods/a'), movedAt('/run/pods/b', 'readdirent'), TAKES], [RUNNING, RUNNING, RUNNING]);
    expect(await dockerUsage([], ask, atOnce)).toBe('Images\t1GB');
    expect(asked.filter((one) => one === 'system df')).toHaveLength(4);
  });

  it('is asked again when the container stopped, or was removed, after its file went away', async () => {
    const { ask } = docker([movedAt('/run/pods/a'), movedAt('/run/pods/a'), movedAt('/run/pods/b'), TAKES], [RUNNING, EXITED, GONE]);
    expect(await dockerUsage([], ask, atOnce)).toBe('Images\t1GB');
  });

  it('is given up on when the same file is missing again from a container that was already not running, as nothing is changing it', async () => {
    const { asked, ask } = docker([movedAt('/run/pods/a'), movedAt('/run/pods/a')], [EXITED, EXITED]);
    await expect(dockerUsage([], ask, atOnce)).rejects.toThrow(`container ${LEAVING.slice(0, 12)} is exited, so nothing changes its files, and Docker again found /run/pods/a listed there and missing`);
    expect(asked).toEqual(['system df', 'container inspect', 'system df', 'container inspect']);
  });

  it('is given up on at once when the folder that holds all a container wrote is missing, running or not', async () => {
    const { asked, ask } = docker([movedAt('')], [RUNNING]);
    await expect(dockerUsage([], ask, atOnce)).rejects.toThrow(`container ${LEAVING.slice(0, 12)} is running and its files are gone, so Docker cannot list what takes its room until it is removed`);
    expect(asked).toEqual(['system df', 'container inspect']);
  });

  it('is given up on at once for any other refusal, with Docker\'s own words', async () => {
    const { asked, ask } = docker([{ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon\n' }]);
    await expect(dockerUsage([], ask, atOnce)).rejects.toThrow('docker system df failed (exit 1): Cannot connect to the Docker daemon');
    expect(asked).toEqual(['system df']);
  });
});
