import { describe, expect, it } from 'vitest';
import { pacedBy } from '@koala/engine-core/probed';
import { fakeCommands, type Answer } from '../testing/fake-commands.js';
import type { Command } from './commands.js';
import type { ComposeProject } from './compose.js';
import { removeComposed, removeDockerContainer } from './container-removal.js';

const argv = ({ command, args = [] }: Command): string => `${command} ${args.join(' ')}`;

const answering = (answers: Record<string, Answer | Answer[]>) => {
  const asked = new Map<string, number>();
  return fakeCommands((command) => {
    const said = argv(command);
    const answer = answers[said];
    if (!Array.isArray(answer)) return answer;
    const times = asked.get(said) ?? 0;
    asked.set(said, times + 1);
    return answer[Math.min(times, answer.length - 1)];
  });
};

const GIVE_UP = { code: 1, stderr: 'Error response from daemon: cannot stop container: 8729: tried to kill container, but did not receive an exit event\n' };
const THERE = { stdout: 'running\n' };
const NOT_THERE = { code: 1, stderr: 'error: no such object: web\n' };

describe('removing a container', () => {
  it('ends it with no grace clock and removes it with its volumes, and one that is not there is left as it is', async () => {
    const commands = answering({
      'docker inspect -f {{.State.Status}} web': THERE,
      'docker stop --signal KILL --timeout -1 web': { stdout: 'web\n' },
      'docker rm --volumes web': { stdout: 'web\n' },
      'docker inspect -f {{.State.Status}} gone': { code: 1, stderr: 'error: no such object: gone\n' },
    });
    await removeDockerContainer(commands, 'web');
    await removeDockerContainer(commands, 'gone');
    expect(commands.ran.map(argv)).toEqual([
      'docker inspect -f {{.State.Status}} web',
      'docker stop --signal KILL --timeout -1 web',
      'docker rm --volumes web',
      'docker inspect -f {{.State.Status}} gone',
    ]);
  });

  it('takes Docker giving up on a kill for want of an exit event as still ending, waits on the container\'s own exit, then removes it', async () => {
    const commands = answering({
      'docker inspect -f {{.State.Status}} web': THERE,
      'docker stop --signal KILL --timeout -1 web': GIVE_UP,
      'docker wait web': { stdout: '137\n' },
      'docker rm --volumes web': { stdout: 'web\n' },
    });
    await removeDockerContainer(commands, 'web');
    expect(commands.ran.map(argv).slice(1)).toEqual(['docker stop --signal KILL --timeout -1 web', 'docker wait web', 'docker rm --volumes web']);
  });

  it('is done when the container ended and went while Docker was giving up on its kill', async () => {
    const commands = answering({
      'docker inspect -f {{.State.Status}} web': [THERE, NOT_THERE],
      'docker stop --signal KILL --timeout -1 web': GIVE_UP,
      'docker wait web': { code: 1, stderr: 'Error response from daemon: No such container: web\n' },
    });
    await removeDockerContainer(commands, 'web');
    expect(commands.ran.map(argv).slice(2)).toEqual(['docker wait web', 'docker inspect -f {{.State.Status}} web']);
  });

  it('refuses a removal Docker failed for a reason that will not change while the container is still there, saying what Docker said', async () => {
    const commands = answering({
      'docker inspect -f {{.State.Status}} web': THERE,
      'docker stop --signal KILL --timeout -1 web': { code: 1, stderr: 'Error response from daemon: cannot kill container: web: permission denied\n' },
    });
    await expect(removeDockerContainer(commands, 'web')).rejects.toThrow('docker stop --signal KILL --timeout -1 web failed and web is still there: Error response from daemon: cannot kill container: web: permission denied');
  });

  it('takes a removal another run already has under way as the removal, and is done once that one has removed the container', async () => {
    const commands = answering({
      'docker inspect -f {{.State.Status}} web': [THERE, { stdout: 'removing\n' }, NOT_THERE],
      'docker stop --signal KILL --timeout -1 web': { stdout: 'web\n' },
      'docker rm --volumes web': { code: 1, stderr: 'Error response from daemon: removal of container web is already in progress\n' },
    });
    await removeDockerContainer(commands, 'web', undefined, pacedBy(async () => undefined));
    expect(commands.ran.map(argv).slice(2)).toEqual([
      'docker rm --volumes web',
      'docker inspect -f {{.State.Status}} web',
      'docker inspect -f {{.State.Status}} web',
    ]);
  });

  it('refuses when the removal another run had under way ended with the container still there, saying how it was left', async () => {
    const commands = answering({
      'docker inspect -f {{.State.Status}} web': [THERE, { stdout: 'dead\n' }],
      'docker stop --signal KILL --timeout -1 web': { stdout: 'web\n' },
      'docker rm --volumes web': { code: 1, stderr: 'Error response from daemon: removal of container web is already in progress\n' },
    });
    await expect(removeDockerContainer(commands, 'web', undefined, pacedBy(async () => undefined))).rejects.toThrow('another removal of web ended and left it dead');
  });

  it('refuses when Docker cannot say whether the container is there, never taking that as gone', async () => {
    const commands = answering({ 'docker inspect -f {{.State.Status}} web': { code: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n' } });
    await expect(removeDockerContainer(commands, 'web')).rejects.toThrow('docker could not say whether web is there: Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?');
  });

  it('asks the Docker it is given', async () => {
    const commands = answering({ 'docker inspect -f {{.State.Status}} web': NOT_THERE });
    await removeDockerContainer(commands, 'web', { DOCKER_HOST: 'unix:///run/user/1000/docker.sock' });
    expect(commands.ran.map((command) => command.env)).toEqual([{ DOCKER_HOST: 'unix:///run/user/1000/docker.sock' }]);
  });
});

describe('removing the containers of compose files', () => {
  it('removes each container the files declare through the one removal, leaves what other files of the project declare, then takes down what is left of them', async () => {
    const compose: ComposeProject = { program: ['docker-compose'], files: ['/dev/temporal.yml'] };
    const commands = answering({
      'docker-compose -f /dev/temporal.yml ps --all --orphans=false --format {{.Name}}': { stdout: 'dev-temporal-1\ndev-postgresql-1\n' },
      'docker inspect -f {{.State.Status}} dev-temporal-1': THERE,
      'docker stop --signal KILL --timeout -1 dev-temporal-1': { stdout: '' },
      'docker rm --volumes dev-temporal-1': { stdout: '' },
      'docker inspect -f {{.State.Status}} dev-postgresql-1': { code: 1, stderr: 'error: no such object: dev-postgresql-1\n' },
      'docker-compose -f /dev/temporal.yml down --volumes': { stdout: '' },
    });
    expect(await removeComposed(commands, compose)).toEqual(['dev-temporal-1', 'dev-postgresql-1']);
    expect(commands.ran.map(argv)).toEqual([
      'docker-compose -f /dev/temporal.yml ps --all --orphans=false --format {{.Name}}',
      'docker inspect -f {{.State.Status}} dev-temporal-1',
      'docker stop --signal KILL --timeout -1 dev-temporal-1',
      'docker rm --volumes dev-temporal-1',
      'docker inspect -f {{.State.Status}} dev-postgresql-1',
      'docker-compose -f /dev/temporal.yml down --volumes',
    ]);
  });

  it('fails a take-down Compose refuses with what Compose said about it', async () => {
    const compose: ComposeProject = { program: ['docker-compose'], files: ['/dev/temporal.yml'] };
    const commands = answering({
      'docker-compose -f /dev/temporal.yml ps --all --orphans=false --format {{.Name}}': { stdout: '' },
      'docker-compose -f /dev/temporal.yml down --volumes': { code: 1, stderr: ' Network dev_default  Removing\nError response from daemon: error while removing network: network dev_default has active endpoints\n' },
    });
    await expect(removeComposed(commands, compose)).rejects.toMatchObject({
      message: expect.stringContaining('down --volumes exited with 1') as unknown,
      tail: [' Network dev_default  Removing', 'Error response from daemon: error while removing network: network dev_default has active endpoints'],
    });
  });
});
