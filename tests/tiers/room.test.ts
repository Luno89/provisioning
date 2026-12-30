import { describe, expect, it } from 'vitest';
import { runSteps } from '@koala/provision';
import { fakeCommands, memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { dockerRooms, KUBELET, suitesBeside, type Place } from './room.js';

const GB = 1024 ** 3;
const docker = (store = 'io.containerd.snapshotter.v1', address = '/run/containerd/containerd.sock') => fakeCommands((command) => {
  if (command.command === 'containerd') return { stdout: 'disabled_plugins = [\'cri\']\nroot = \'/data/images\'\nstate = \'/run/containerd\'\n' };
  if (command.args?.[0] === 'info') return { stdout: `/data/docker\n[["driver-type","${store}"]]\n${address}\n` };
  return { stdout: 'Images (37.75GB)\nBuild Cache (23.71GB)\n' };
});
const places = (known: Record<string, Place>) => async (path: string): Promise<Place | undefined> => known[path];
const root = (free: number): Place => ({ free: free * GB, size: 100 * GB, device: 1 });
const home = (free: number): Place => ({ free: free * GB, size: 600 * GB, device: 2 });
const titles = async (store: string | undefined, known: Record<string, Place>): Promise<string[]> => (await dockerRooms(docker(store), 'a build', 6 * GB, places(known))).map((step) => step.title);

describe('the room where Docker keeps what it builds', () => {
  it('is read on each filesystem for what is really on it: Docker\'s images where containerd keeps them, beside the pods of this computer\'s cluster, and Docker\'s volumes on another', async () => {
    expect(await titles(undefined, { '/data/images': root(20), [KUBELET]: root(20), '/data/docker': home(200) })).toEqual([
      'Room in /data/images: 20.0 GB free, 11.0 GB needed for a build, with 5.0 GB of it left over, below which a cluster on that filesystem stops its pods',
      'Room in /data/docker: 200.0 GB free, 30.0 GB needed for the clusters tests run in Docker, below which they stop their pods',
    ]);
  });

  it('asks for the cluster\'s share on a filesystem of its own, and for none where this computer has no cluster', async () => {
    expect(await titles(undefined, { '/data/images': home(200), '/data/docker': home(200), [KUBELET]: root(20) })).toEqual([
      'Room in /data/images: 200.0 GB free, 36.0 GB needed for a build, with 30.0 GB of it left over, below which a cluster on that filesystem stops its pods',
      `Room in ${KUBELET}: 20.0 GB free, 5.0 GB needed for this computer's cluster, below which it stops its pods`,
    ]);
    expect(await titles('overlay2', { '/data/docker': home(200) })).toEqual([
      'Room in /data/docker: 200.0 GB free, 36.0 GB needed for a build, with 30.0 GB of it left over, below which a cluster on that filesystem stops its pods',
    ]);
  });

  it('looks in Docker\'s own folder where Docker runs a containerd of its own, whose images it keeps there', async () => {
    const steps = await dockerRooms(docker(undefined, '/var/run/docker/containerd/containerd.sock'), 'a build', 6 * GB, places({ '/data/docker': home(200), '/data/images': root(20) }));
    expect(steps.map((step) => step.title)).toEqual([expect.stringMatching(/^Room in \/data\/docker: 200\.0 GB free, 36\.0 GB needed for a build/)]);
  });

  it('refuses a build that would fill it, with what Docker keeps there and the one command that frees Koala\'s leftovers', async () => {
    const commands = docker();
    const steps = await dockerRooms(commands, 'a build', 6 * GB, places({ '/data/images': root(9), [KUBELET]: root(9), '/data/docker': home(200) }));
    expect((await stepFailureOf(runSteps(steps, { commands }, memoryReporter()))).why)
      .toBe('only 9.0 GB is free in /data/images, and 11.0 GB is needed for a build, with 5.0 GB of it left over, below which a cluster on that filesystem stops its pods; using it: Images (37.75GB), Build Cache (23.71GB); npm run images:sweep frees what Koala left there and no longer uses');
  });
});

describe('the room VM suites need side by side', () => {
  it('counts how many suites the disk has room for side by side, and one when it has room for none so the room check is what refuses', () => {
    expect(suitesBeside(131.7 * GB, 120 * GB)).toBe(1);
    expect(suitesBeside(250 * GB, 120 * GB)).toBe(2);
    expect(suitesBeside(90 * GB, 120 * GB)).toBe(1);
  });
});
