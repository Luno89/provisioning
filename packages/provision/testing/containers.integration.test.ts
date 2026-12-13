import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { localCommands } from '../src/local-commands.js';
import { containersOn, THIS_CHECKOUT, throwawayLabel, throwawayLabels } from './containers.js';

const run = promisify(execFile);
const containers = containersOn(localCommands(process.env));
const removeThrowaway = (name: string): Promise<void> => containers.remove(name);
const sweepThrowaways = (): Promise<string[]> => containers.sweepThrowaways((made) => made === THIS_CHECKOUT || checkouts.includes(made));
const IMAGE = 'alpine:3.20';
const made: string[] = [];
afterEach(async () => { for (const name of made.splice(0).reverse()) if (await alive(name)) await removeThrowaway(name); });

const alive = async (name: string) => (await run('docker', ['ps', '-a', '--filter', `name=^${name}$`, '--format', '{{.Names}}'])).stdout.trim() === name;
const named = (what: string) => { const name = `koala-throwaway-${what}-${randomUUID().slice(0, 8)}`; made.push(name); return name; };
const settled = (sweep: Promise<string[]>) => sweep.then((removed) => ({ removed }), (failure: Error) => ({ failed: failure.message }));
const checkouts: string[] = [];
afterAll(() => { for (const folder of checkouts) rmSync(folder, { recursive: true, force: true }); });
const checkout = () => { const folder = mkdtempSync(join(tmpdir(), 'koala-checkout-')); checkouts.push(folder); return folder; };

async function deadPid(): Promise<number> {
  const dead = spawn('true');
  await new Promise((done) => dead.once('exit', done));
  return dead.pid!;
}

async function slowToTearDown(target: string): Promise<() => Promise<void>> {
  const pid = (await run('docker', ['inspect', '-f', '{{.State.Pid}}', target])).stdout.trim();
  const holder = named('holder');
  await run('docker', ['run', '-d', '--name', holder, ...throwawayLabel(), '--privileged', '--pid=host', IMAGE, 'sh', '-c', `nsenter -t ${pid} -p sleep infinity & echo $! > /held; wait`]);
  const inside = (script: string) => run('docker', ['exec', holder, 'sh', '-c', script]);
  const entered = `h=$(cat /held) && c=$(cat /proc/$h/task/$h/children | tr -d ' ') && [ -n "$c" ] && [ "$(readlink /proc/$c/ns/pid)" = "$(readlink /proc/${pid}/ns/pid)" ]`;
  const holds = async (): Promise<boolean> => (await inside(`${entered} && echo in || echo out`)).stdout.trim() === 'in';
  while (!await holds()) {
    for (const name of [target, holder]) {
      if ((await run('docker', ['inspect', '-f', '{{.State.Running}}', name])).stdout.trim() !== 'true') throw new Error(`${name} stopped before the holder entered ${target}'s processes: ${(await run('docker', ['logs', holder])).stderr}`);
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  await inside('kill -STOP $(cat /held)');
  return async () => { await inside('kill -CONT $(cat /held)'); };
}

describe('throwaway containers a test run leaves when it is killed', () => {
  it('are removed by the next run once the process that made them is gone, and one whose maker still runs is kept', async () => {
    const orphan = named('orphan');
    const kept = named('kept');
    await run('docker', ['create', '--name', orphan, ...throwawayLabel(await deadPid()), IMAGE, 'true']);
    await run('docker', ['create', '--name', kept, ...throwawayLabel(), IMAGE, 'true']);
    await sweepThrowaways();
    expect(await alive(orphan)).toBe(false);
    expect(await alive(kept)).toBe(true);
  });

  it('are swept by two sweeps side by side, each taking only the orphans of the checkouts it sweeps, neither waiting on the other', async () => {
    const first = checkout();
    const second = checkout();
    const ofFirst = named('of-first');
    const ofSecond = named('of-second');
    await run('docker', ['run', '-d', '--name', ofFirst, ...throwawayLabel(await deadPid(), first), IMAGE, 'sleep', 'infinity']);
    await run('docker', ['create', '--name', ofSecond, ...throwawayLabel(await deadPid(), second), IMAGE, 'true']);
    const release = await slowToTearDown(ofFirst);
    const firstSweep = settled(containers.sweepThrowaways((made) => made === first));
    const secondSweep = await settled(containers.sweepThrowaways((made) => made === second));
    await release();
    expect([await firstSweep, secondSweep]).toEqual([{ removed: [ofFirst] }, { removed: [ofSecond] }]);
    expect(await alive(ofFirst)).toBe(false);
    expect(await alive(ofSecond)).toBe(false);
  });

  it('are removed by any checkout once the checkout that made them is gone, as a removed worktree\'s are, with their networks', async () => {
    const removed = checkout();
    const container = named('of-removed');
    const network = `koala-throwaway-net-${randomUUID().slice(0, 8)}`;
    await run('docker', ['create', '--name', container, ...throwawayLabel(await deadPid(), removed), IMAGE, 'true']);
    await run('docker', ['network', 'create', ...throwawayLabel(await deadPid(), removed), network]);
    rmSync(removed, { recursive: true, force: true });
    expect((await containers.throwawayOrphans()).map((one) => one.name)).toContain(container);
    expect((await containers.throwawayOrphanNetworks()).map((one) => one.name)).toContain(network);
    await sweepThrowaways();
    expect(await alive(container)).toBe(false);
    expect((await containers.throwawayOrphanNetworks()).map((one) => one.name)).not.toContain(network);
  });
});

describe('a compose project a test run leaves when it is killed', () => {
  const COMPOSE = join(import.meta.dirname, '../../../bin/docker-compose');
  const ofProject = async (project: string, kind: 'ps -a' | 'network ls' | 'volume ls') =>
    (await run('docker', [...kind.split(' '), '-q', '--filter', `label=com.docker.compose.project=${project}`])).stdout.trim().split('\n').filter(Boolean);

  it('is taken whole by the next run once the process that made it is gone: its containers, its network and its volumes', async () => {
    const project = `koala-throwaway-project-${randomUUID().slice(0, 8)}`;
    const folder = checkout();
    const file = join(folder, 'compose.yml');
    const labels = Object.entries(throwawayLabels(await deadPid())).map(([key, value]) => `      ${key}: "${value}"`);
    writeFileSync(file, ['services:', '  one:', `    image: ${IMAGE}`, '    command: ["true"]', '    labels:', ...labels, '    volumes: ["data:/data"]', 'volumes:', '  data: {}', ''].join('\n'));
    await run(COMPOSE, ['-p', project, '-f', file, 'create']);
    expect(await ofProject(project, 'ps -a')).toHaveLength(1);
    const removed = await sweepThrowaways();
    expect(removed).toContain(project);
    expect(await ofProject(project, 'ps -a')).toEqual([]);
    expect(await ofProject(project, 'network ls')).toEqual([]);
    expect(await ofProject(project, 'volume ls')).toEqual([]);
  });
});

describe('removing a throwaway container', () => {
  it('waits for a container whose teardown outlasts the ten seconds Docker gives a kill, and then removes it', async () => {
    const outlasting = named('outlasting');
    const beside = named('beside');
    for (const name of [outlasting, beside]) await run('docker', ['run', '-d', '--name', name, ...throwawayLabel(), IMAGE, 'sleep', 'infinity']);
    const releases = [await slowToTearDown(outlasting), await slowToTearDown(beside)];
    const removing = removeThrowaway(outlasting).then(() => 'removed', (failure: Error) => failure.message);
    await expect(run('docker', ['rm', '-f', beside])).rejects.toThrow(/could not kill container/);
    for (const release of releases) await release();
    expect(await removing).toBe('removed');
    expect(await alive(outlasting)).toBe(false);
  });
});
