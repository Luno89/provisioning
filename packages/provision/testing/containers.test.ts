import { describe, expect, it } from 'vitest';
import type { Command } from '../src/commands.js';
import { CONTAINER_ENDPOINTS, isContainerEndpoint } from './container-endpoints.js';
import { containersOn, throwawayLabel, THIS_CHECKOUT } from './containers.js';
import { fakeCommands, type Answer } from './fake-commands.js';

const argv = (command: Command): string => [command.command, ...(command.args ?? [])].join(' ');

const dockerAnswering = (answers: Record<string, Answer>) => fakeCommands((command) => answers[argv(command)]);

const NEVER_A_PROCESS = 4_194_305;

describe('the containers a test world runs', () => {
  it('say what state each is in and how it exited, and that one is gone when Docker knows no such container', async () => {
    const commands = dockerAnswering({
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web': { stdout: 'exited 3\n' },
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} gone': { code: 1, stderr: 'Error: No such object: gone\n' },
    });
    const containers = containersOn(commands);
    expect(await containers.status('web')).toEqual({ state: 'exited', code: '3' });
    expect(await containers.status('gone')).toBeUndefined();
  });

  it('say how much memory each uses now, in bytes, in whichever unit Docker gives it', async () => {
    const commands = dockerAnswering({
      'docker stats --no-stream --format {{.MemUsage}} index': { stdout: '123.5MiB / 31.25GiB\n' },
      'docker stats --no-stream --format {{.MemUsage}} vectors': { stdout: '1.5GiB / 31.25GiB\n' },
      'docker stats --no-stream --format {{.MemUsage}} tiny': { stdout: '512KiB / 1GiB\n' },
    });
    const containers = containersOn(commands);
    expect(await containers.memoryInUse('index')).toBe(Math.round(123.5 * 1024 ** 2));
    expect(await containers.memoryInUse('vectors')).toBe(Math.round(1.5 * 1024 ** 3));
    expect(await containers.memoryInUse('tiny')).toBe(512 * 1024);
  });

  it('refuse a memory reading Docker gives in a shape they do not know, saying what it said', async () => {
    const containers = containersOn(dockerAnswering({ 'docker stats --no-stream --format {{.MemUsage}} odd': { stdout: '--\n' } }));
    await expect(containers.memoryInUse('odd')).rejects.toThrow('Docker said "--" for the memory odd uses');
  });

  it('are taken away at once with their volumes, and asking to take away one that is gone does nothing', async () => {
    const commands = dockerAnswering({
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web': { stdout: 'running 0\n' },
      'docker stop --signal KILL --timeout -1 web': { stdout: 'web\n' },
      'docker rm --volumes web': { stdout: 'web\n' },
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} gone': { code: 1 },
    });
    const containers = containersOn(commands);
    await containers.remove('web');
    await containers.remove('gone');
    expect(commands.ran.map(argv)).toEqual([
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web',
      'docker stop --signal KILL --timeout -1 web',
      'docker rm --volumes web',
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} gone',
    ]);
  });

  it('name each address and published port they learn as a container\'s, so a test that reaches one is known to reach a real thing', async () => {
    const before = process.env[CONTAINER_ENDPOINTS];
    try {
      delete process.env[CONTAINER_ENDPOINTS];
      const containers = containersOn(dockerAnswering({
        'docker inspect -f {{with index .NetworkSettings.Networks "net"}}{{.IPAddress}}{{end}} pit': { stdout: '172.18.0.5\n' },
        'docker inspect -f {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}} store': { stdout: '172.19.0.2\n' },
        'docker port store 9000': { stdout: '0.0.0.0:49153\n[::]:49153\n' },
      }));
      await containers.addressOn('pit', 'net');
      await containers.addressOf('store');
      await containers.published('store', 9000);
      expect([['172.18.0.5', 25], ['172.19.0.2', 9000], ['127.0.0.1', 49153], ['localhost', 49153], ['::1', 49153]].map(([host, port]) => isContainerEndpoint(process.env, { host: String(host), port: Number(port) }))).toEqual([true, true, true, true, true]);
      expect(isContainerEndpoint(process.env, { host: '127.0.0.1', port: 27017 })).toBe(false);
      expect(isContainerEndpoint(process.env, { host: '172.18.0.6', port: 25 })).toBe(false);
    } finally {
      if (before === undefined) delete process.env[CONTAINER_ENDPOINTS]; else process.env[CONTAINER_ENDPOINTS] = before;
    }
  });

  it('give their last lines, what they wrote to stderr included', async () => {
    const commands = dockerAnswering({ 'docker logs --tail 2 web': { stdout: 'listening\n', stderr: 'the data folder is not writable\n' } });
    expect(await containersOn(commands).logs('web', 2)).toBe('listening\nthe data folder is not writable');
  });

  it('run a command inside one, as a user, with what it reads given to it', async () => {
    const commands = fakeCommands((command) => (argv(command) === 'docker exec -i --user 0 db mongosh --quiet' ? { stdout: `${command.stdin ?? ''} read\n` } : undefined));
    expect(await containersOn(commands).exec('db', ['mongosh', '--quiet'], { user: '0', input: 'db.ping()' })).toBe('db.ping() read');
  });

  it('run a command in a throwaway one to its end, removed once it exits, and give what it printed', async () => {
    const label = throwawayLabel().join(' ');
    const commands = dockerAnswering({ [`docker run --rm ${label} --network container:temporal tools temporal operator namespace list`]: { stdout: 'default\n' } });
    expect(await containersOn(commands).runToEnd(['--network', 'container:temporal', 'tools', 'temporal', 'operator', 'namespace', 'list'])).toBe('default');
  });

  it('left by a test run that is gone are found whichever checkout made them, each with its maker and checkout, and those whose maker still runs are kept', async () => {
    const gone = NEVER_A_PROCESS;
    const commands = dockerAnswering({
      [`docker ps -a --filter label=koala.throwaway-checkout --format {{.Names}} {{.Label "koala.throwaway-of"}} {{.Label "koala.throwaway-checkout"}}`]: {
        stdout: `orphan ${gone} ${THIS_CHECKOUT}\nkept ${process.pid} ${THIS_CHECKOUT}\nworktree-gone ${gone} /nowhere/worktree\nother-checkout ${gone} ${process.cwd()}\nother-kept ${process.pid} ${process.cwd()}\n`,
      },
    });
    expect(await containersOn(commands).throwawayOrphans()).toEqual([
      { name: 'orphan', pid: gone, checkout: THIS_CHECKOUT },
      { name: 'worktree-gone', pid: gone, checkout: '/nowhere/worktree' },
      { name: 'other-checkout', pid: gone, checkout: process.cwd() },
    ]);
    expect(throwawayLabel(gone)).toEqual(['--label', `koala.throwaway-of=${gone}`, '--label', `koala.throwaway-checkout=${THIS_CHECKOUT}`]);
  });

  it('networks left by a test run that is gone are found the same way, so a stopped run cannot use up Docker\'s address pools', async () => {
    const gone = NEVER_A_PROCESS;
    const commands = dockerAnswering({
      [`docker network ls --filter label=koala.throwaway-checkout --format {{.Name}} {{.Label "koala.throwaway-of"}} {{.Label "koala.throwaway-checkout"}}`]: {
        stdout: `mail-1a2b ${gone} ${THIS_CHECKOUT}\nmail-kept ${process.pid} ${THIS_CHECKOUT}\nmail-worktree-gone ${gone} /nowhere/worktree\nmail-other ${gone} ${process.cwd()}\n`,
      },
    });
    expect((await containersOn(commands).throwawayOrphanNetworks()).map((one) => one.name)).toEqual(['mail-1a2b', 'mail-worktree-gone', 'mail-other']);
  });

  it('compose projects left by a test run that is gone are found whichever checkout made them, each with its maker and checkout', async () => {
    const gone = NEVER_A_PROCESS;
    const commands = dockerAnswering({
      [`docker ps -a --filter label=koala.throwaway-checkout --filter label=com.docker.compose.project --format {{.Names}} {{.Label "com.docker.compose.project"}} {{.Label "koala.throwaway-of"}} {{.Label "koala.throwaway-checkout"}}`]: {
        stdout: `k3s-1 stack-a ${gone} ${process.cwd()}\nk3s-2 stack-a ${gone} ${process.cwd()}\nlive-1 stack-b ${process.pid} ${process.cwd()}\n`,
      },
    });
    expect(await containersOn(commands).throwawayOrphanProjects()).toEqual([{ project: 'stack-a', containers: ['k3s-1', 'k3s-2'], pid: gone, checkout: process.cwd() }]);
  });

  it('are taken away by two sweeps at once: the one Docker says has no such container any more is gone, and the sweep goes on', async () => {
    let asked = 0;
    let inspected = 0;
    const commands = fakeCommands((command) => {
      const said = argv(command);
      if (said === 'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web') return asked++ === 0 ? { stdout: 'running 0\n' } : { code: 1, stderr: 'Error: No such object: web\n' };
      if (said === 'docker stop --signal KILL --timeout -1 web') return { code: 1, stderr: 'Error response from daemon: No such container: web\n' };
      if (said === 'docker network inspect -f {{.Name}} mail') return inspected++ === 0 ? { stdout: 'mail\n' } : { code: 1, stderr: 'Error: network mail not found\n' };
      if (said === 'docker network rm mail') return { code: 1, stderr: 'Error response from daemon: network mail not found\n' };
      return undefined;
    });
    const containers = containersOn(commands);
    await containers.remove('web');
    await containers.removeNetwork('mail');
    expect(commands.ran.map(argv)).toEqual([
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web',
      'docker stop --signal KILL --timeout -1 web',
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web',
      'docker network inspect -f {{.Name}} mail',
      'docker network rm mail',
      'docker network inspect -f {{.Name}} mail',
    ]);
  });

  it('take a compose project\'s volume away that another sweep took away at the same moment, as gone', async () => {
    let inspected = 0;
    const commands = fakeCommands((command) => {
      const said = argv(command);
      if (said === 'docker ps -a --filter label=com.docker.compose.project=stack --format {{.Names}}') return { stdout: '' };
      if (said === 'docker network ls --filter label=com.docker.compose.project=stack --format {{.Name}}') return { stdout: '' };
      if (said === 'docker volume ls --filter label=com.docker.compose.project=stack --format {{.Name}}') return { stdout: 'stack_data\n' };
      if (said === 'docker volume rm stack_data') return { code: 1, stderr: 'Error response from daemon: get stack_data: no such volume\n' };
      if (said === 'docker volume inspect -f {{.Name}} stack_data') return inspected++ === 0 ? { code: 1, stderr: 'Error: No such volume: stack_data\n' } : undefined;
      return undefined;
    });
    await containersOn(commands).removeProject('stack');
    expect(commands.ran.map(argv).slice(-2)).toEqual(['docker volume rm stack_data', 'docker volume inspect -f {{.Name}} stack_data']);
  });

  it('are still ending when Docker gives up on a kill for want of an exit event, so the removal waits on the container\'s own exit and then takes it away', async () => {
    const commands = dockerAnswering({
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} k3s': { stdout: 'running 0\n' },
      'docker stop --signal KILL --timeout -1 k3s': { code: 1, stderr: 'Error response from daemon: cannot stop container: 8729: tried to kill container, but did not receive an exit event\n' },
      'docker wait k3s': { stdout: '137\n' },
      'docker rm --volumes k3s': { stdout: 'k3s\n' },
    });
    await containersOn(commands).remove('k3s');
    expect(commands.ran.map(argv)).toEqual([
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} k3s',
      'docker stop --signal KILL --timeout -1 k3s',
      'docker wait k3s',
      'docker rm --volumes k3s',
    ]);
  });

  it('are gone when the container ended and went while Docker was giving up on its kill', async () => {
    let inspected = 0;
    const commands = fakeCommands((command) => {
      const said = argv(command);
      if (said === 'docker inspect -f {{.State.Status}} {{.State.ExitCode}} k3s') return inspected++ === 0 ? { stdout: 'running 0\n' } : { code: 1, stderr: 'Error: No such object: k3s\n' };
      if (said === 'docker stop --signal KILL --timeout -1 k3s') return { code: 1, stderr: 'Error response from daemon: cannot stop container: 8729: tried to kill container, but did not receive an exit event\n' };
      if (said === 'docker wait k3s') return { code: 1, stderr: 'Error response from daemon: No such container: k3s\n' };
      return undefined;
    });
    await containersOn(commands).remove('k3s');
    expect(commands.ran.map(argv).slice(2)).toEqual(['docker wait k3s', 'docker inspect -f {{.State.Status}} {{.State.ExitCode}} k3s']);
  });

  it('refuse a removal Docker failed while the container is still there, saying what Docker said', async () => {
    const commands = dockerAnswering({
      'docker inspect -f {{.State.Status}} {{.State.ExitCode}} web': { stdout: 'running 0\n' },
      'docker stop --signal KILL --timeout -1 web': { code: 1, stderr: 'Error response from daemon: cannot kill container: web: permission denied\n' },
    });
    await expect(containersOn(commands).remove('web')).rejects.toThrow('docker stop --signal KILL --timeout -1 web failed and web is still there: Error response from daemon: cannot kill container: web: permission denied');
  });

  it('make a network of their own, marked as the test run\'s, and name the address the host reaches it from', async () => {
    const label = throwawayLabel().join(' ');
    const commands = dockerAnswering({
      [`docker network create ${label} mail-1a2b`]: { stdout: 'f00d\n' },
      'docker network inspect -f {{range .IPAM.Config}}{{.Gateway}} {{end}} mail-1a2b': { stdout: '192.168.32.1 \n' },
    });
    expect(await containersOn(commands).makeNetwork('mail-1a2b')).toBe('192.168.32.1');
  });

  it('name the address one has on a given network of the several it is on', async () => {
    const commands = dockerAnswering({ 'docker inspect -f {{with index .NetworkSettings.Networks "outside"}}{{.IPAddress}}{{end}} mail': { stdout: '192.168.48.2\n' } });
    expect(await containersOn(commands).addressOn('mail', 'outside')).toBe('192.168.48.2');
  });

  it('refuse to name an address on a network one is not on', async () => {
    const commands = dockerAnswering({ 'docker inspect -f {{with index .NetworkSettings.Networks "elsewhere"}}{{.IPAddress}}{{end}} mail': { stdout: '\n' } });
    await expect(containersOn(commands).addressOn('mail', 'elsewhere')).rejects.toThrow('mail has no address on the network elsewhere');
  });

  it('take a network away, and asking to take away one that is gone does nothing', async () => {
    const commands = dockerAnswering({
      'docker network inspect -f {{.Name}} mail-1a2b': { stdout: 'mail-1a2b\n' },
      'docker network rm mail-1a2b': { stdout: 'mail-1a2b\n' },
      'docker network inspect -f {{.Name}} gone': { code: 1, stderr: 'Error: network gone not found\n' },
    });
    const containers = containersOn(commands);
    await containers.removeNetwork('mail-1a2b');
    await containers.removeNetwork('gone');
    expect(commands.ran.map(argv)).toEqual([
      'docker network inspect -f {{.Name}} mail-1a2b',
      'docker network rm mail-1a2b',
      'docker network inspect -f {{.Name}} gone',
    ]);
  });

  it('name the port Docker published for one they serve inside', async () => {
    const commands = dockerAnswering({ 'docker port web 8080': { stdout: '127.0.0.1:49153\n[::1]:49153\n' } });
    expect(await containersOn(commands).published('web', 8080)).toBe(49153);
  });
});
