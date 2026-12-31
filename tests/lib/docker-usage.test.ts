import { describe, expect, it } from 'vitest';
import { pacedBy } from '@koala/engine-core/probed';
import { dockerUsage, type DockerAnswer } from './docker-usage.js';

const LEAVING = 'f'.repeat(64);
const VANISHED: DockerAnswer = { code: 1, stdout: '', stderr: `Error response from daemon: failed to retrieve container list: rw layer snapshot not found for container ${LEAVING}\n` };
const GONE: DockerAnswer = { code: 1, stdout: '', stderr: `Error response from daemon: No such container: ${LEAVING}\n` };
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

  it('is given up on at once for any other refusal, with Docker\'s own words', async () => {
    const { asked, ask } = docker([{ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon\n' }]);
    await expect(dockerUsage([], ask, atOnce)).rejects.toThrow('docker system df failed (exit 1): Cannot connect to the Docker daemon');
    expect(asked).toEqual(['system df']);
  });
});
