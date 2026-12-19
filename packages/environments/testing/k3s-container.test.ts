import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Command } from '@koala/provision';
import { fakeCommands } from '@koala/provision/testing';
import { k3sContainer, K3S_FOLDER_LABEL, type K3sPlace } from './k3s-container.js';

const argv = ({ command, args = [] }: Command): string => `${command} ${args.join(' ')}`;

async function placed(): Promise<K3sPlace> {
  const folder = await mkdtemp(join(tmpdir(), 'koala-k3s-removal-'));
  await writeFile(join(folder, 'k3s-compose.json'), '{}');
  return { image: 'rancher/k3s', name: 'koala-k3s-1a2b3c4d', folder, port: '6443' };
}

describe('removing k3s run in a container for a test layer', () => {
  it('waits on the container\'s own exit, past the deadline Docker gives a kill, and then takes it and its folder away', async () => {
    const place = await placed();
    let inspected = 0;
    const commands = fakeCommands((command) => {
      const said = argv(command);
      if (said.includes(' down ')) return { code: 1, stderr: `Error response from daemon: cannot stop container: 8729: tried to kill container, but did not receive an exit event\n` };
      if (said === `docker ps -a --filter label=${K3S_FOLDER_LABEL}=${place.folder} --format {{.Names}}`) return { stdout: `${place.name}\n` };
      if (said === `docker inspect -f {{.State.Status}} {{.State.ExitCode}} ${place.name}`) return inspected++ === 0 ? { stdout: 'running 0\n' } : { code: 1, stderr: `Error: No such object: ${place.name}\n` };
      if (said === `docker stop --signal KILL --timeout -1 ${place.name}`) return { code: 1, stderr: 'Error response from daemon: cannot stop container: 8729: tried to kill container, but did not receive an exit event\n' };
      if (said === `docker wait ${place.name}`) return { stdout: '137\n' };
      if (said === `docker rm --volumes ${place.name}`) return { stdout: `${place.name}\n` };
      if (said.includes(`--filter label=com.docker.compose.project=${place.name} `)) return { stdout: '' };
      return undefined;
    });
    const told: string[] = [];
    await k3sContainer(place).remove({ commands }, { line: (line) => { told.push(line); } });
    const asked = commands.ran.map(argv);
    expect(asked.filter((one) => one.endsWith(` ${place.name}`))).toEqual([
      `docker inspect -f {{.State.Status}} {{.State.ExitCode}} ${place.name}`,
      `docker stop --signal KILL --timeout -1 ${place.name}`,
      `docker wait ${place.name}`,
      `docker rm --volumes ${place.name}`,
    ]);
    expect(asked.filter((one) => one.includes(' down '))).toEqual([]);
    expect(existsSync(place.folder)).toBe(false);
    expect(told).toEqual([`removed k3s's container ${place.name} and ${place.folder}; the image caches are kept for the next run`]);
  });
});
