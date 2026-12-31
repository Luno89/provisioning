import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Streams } from '@koala/engine-core/processes';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { runOver } from './agent-bundle.js';
import { systemInstallDeps } from './agent-install.js';
import { confinedOver, type Confined, type Reach } from './confinement.js';
import { createLocalFsDriver } from './local-fs-driver.js';
import { hostCluster, stoppableHost } from './machine-cluster.js';
import { meshIp } from './machine-removal.js';
import { runCommand } from './sandbox-handlers.js';

describe('the mesh address of this machine', () => {
  it('is the address tailscale reports', async () => {
    const processes = recordingProcesses(() => ({ stdout: '100.64.0.7\n' }));
    expect(await meshIp(processes)).toBe('100.64.0.7');
    expect(processes.ran).toEqual([{ command: 'tailscale', args: ['ip', '-4'] }]);
  });

  it('is none when tailscale is missing or signed out', async () => {
    expect(await meshIp(recordingProcesses(() => undefined))).toBeUndefined();
    expect(await meshIp(recordingProcesses(() => ({ code: 1, stderr: 'not logged in\n' })))).toBeUndefined();
  });
});

describe('a program the machine host runs', () => {
  it('runs inside the machine root it was given, and answers what it printed', async () => {
    const processes = recordingProcesses(() => ({ stdout: 'active\n' }));
    const host = hostCluster(async () => undefined, { machineRoot: '/srv/machine', processes });
    expect(await host.run('/usr/local/bin/k3s', ['kubectl', '--kubeconfig', '/etc/rancher/k3s/k3s.yaml', 'get', 'nodes'])).toBe('active\n');
    expect(processes.ran[0]).toMatchObject({ command: '/srv/machine/usr/local/bin/k3s', args: ['kubectl', '--kubeconfig', '/srv/machine/etc/rancher/k3s/k3s.yaml', 'get', 'nodes'] });
  });

  it('follows a program inside the machine root, passing on what it prints as it prints it, until it is stopped', async () => {
    const followed: Array<{ command: string; args: readonly string[] }> = [];
    let stopped = '';
    let end: (result: { code: number; stdout: string; stderr: string }) => void = () => undefined;
    const streams: Streams = {
      pipe: async () => { throw new Error('the host pipes nothing here'); },
      start: () => { throw new Error('the host starts nothing here'); },
      follow: (run, onOutput) => {
        followed.push({ command: run.command, args: run.args });
        onOutput('{"type":"ADDED"}\n');
        return { pid: 7, stop: (signal) => { stopped = signal ?? 'SIGKILL'; end({ code: 137, stdout: '', stderr: 'killed' }); }, exited: new Promise(() => undefined), ended: new Promise((resolve) => { end = resolve; }) };
      },
    };
    const heard: string[] = [];
    const host = hostCluster(async () => undefined, { machineRoot: '/srv/machine', streams });
    const watch = await host.follow('/usr/local/bin/k3s', ['kubectl', '--kubeconfig', '/etc/rancher/k3s/k3s.yaml', 'get', '--raw=/api/v1/pods?watch=1'], (chunk) => heard.push(chunk));
    expect(followed).toEqual([{ command: '/srv/machine/usr/local/bin/k3s', args: ['kubectl', '--kubeconfig', '/srv/machine/etc/rancher/k3s/k3s.yaml', 'get', '--raw=/api/v1/pods?watch=1'] }]);
    expect(heard).toEqual(['{"type":"ADDED"}\n']);
    watch.stop();
    expect(await watch.ended).toEqual({ code: 137, stderr: 'killed' });
    expect(stopped).toBe('SIGKILL');
  });

  it('fails a program that exited badly, naming it and what it said', async () => {
    const host = hostCluster(async () => undefined, { processes: recordingProcesses(() => ({ code: 3, stderr: 'unit k3s failed\n' })) });
    await expect(host.run('systemctl', ['start', 'k3s'])).rejects.toThrow('systemctl start k3s exited 3: unit k3s failed');
  });
});

describe('a step of the agent updating itself', () => {
  it('names the step and the line npm said when it failed', async () => {
    const run = runOver(recordingProcesses(() => ({ code: 1, stderr: 'npm warn old\nnpm error code EUSAGE\nnpm error more\n' })));
    await expect(run('npm', ['ci'], '/next')).rejects.toThrow('npm ci failed: npm error code EUSAGE');
  });

  it('answers what a step printed', async () => {
    const processes = recordingProcesses(() => ({ stdout: '{"bundle":"b"}\n' }));
    expect(await runOver(processes)('/usr/bin/node', ['/next/agent.mjs', 'version'], '/next')).toBe('{"bundle":"b"}\n');
    expect(processes.ran[0]).toMatchObject({ cwd: '/next' });
  });
});

describe('installing a coding agent', () => {
  it('says unzip is not installed when it is not there', async () => {
    await expect(systemInstallDeps(recordingProcesses(() => undefined)).unpack('/a.zip', 'zip', '/into')).rejects.toThrow('unzip is not installed on this machine');
  });

  it('unpacks a tarball with tar into the folder it names', async () => {
    const processes = recordingProcesses(() => ({ code: 0 }));
    await systemInstallDeps(processes).unpack('/goose.tar.gz', 'tar', '/into');
    expect(processes.ran[0]).toMatchObject({ command: 'tar', args: ['-xzf', '/goose.tar.gz', '-C', '/into'] });
  });

  it('installs the pinned npm tarball into the folder it names, resolving what it needs as it was when it was released, and answers what npm printed', async () => {
    const processes = recordingProcesses(() => ({ stdout: 'added 12 packages\n', stderr: 'npm warn\n' }));
    expect(await systemInstallDeps(processes).npm('/codex-acp.tgz', '/into', '2026-11-16T21:59:03Z')).toBe('added 12 packages\nnpm warn\n');
    expect(processes.ran[0]).toMatchObject({ command: 'npm', args: ['install', '--prefix', '/into', '--no-save', '--omit=dev', '--ignore-scripts', '--engine-strict', '--no-audit', '--no-fund', '--no-update-notifier', '--before=2026-11-16T21:59:03Z', '/codex-acp.tgz'] });
  });
});

describe('a command a run asks this machine for', () => {
  it('says it timed out at the limit, and runs on with no limit when given none', async () => {
    const processes = recordingProcesses(() => ({ stdout: 'partway\n', runsUntilStopped: true }));
    const result = await runCommand({ rootDir: '/work', hides: [] },'sleep 100000', { timeoutMs: 1, confined: () => processes });
    expect(result).toEqual({ stdout: 'partway\n', stderr: '', exitCode: -1, timedOut: true });
    expect(processes.recorded[0]).toMatchObject({ run: { command: '/bin/sh', args: ['-c', 'sleep 100000'], cwd: '/work' }, io: { group: true }, stoppedWith: 'SIGTERM' });
    const quick = recordingProcesses(() => ({ stdout: 'ok\n', code: 0 }));
    expect(await runCommand({ rootDir: '/work', hides: [] },'true', { timeoutMs: 0, confined: () => quick })).toEqual({ stdout: 'ok\n', stderr: '', exitCode: 0, timedOut: false });
  });

  it('refuses a folder outside the machine root before running anything', async () => {
    const processes = recordingProcesses(() => ({}));
    for (const outside of [{ subPath: '../elsewhere' }, { workspace: '../elsewhere' }]) {
      const result = await runCommand({ rootDir: '/work', hides: [] },'ls', { ...outside, confined: () => processes });
      expect(result).toMatchObject({ exitCode: -1, timedOut: false });
      expect(result.stderr).toContain('escapes the root directory');
    }
    expect(processes.ran).toEqual([]);
  });

  it('is let reach only the workspace it is for, though it starts deeper in it', async () => {
    const reaches: Reach[] = [];
    const processes = recordingProcesses(() => ({ code: 0 }));
    const confined: Confined = (reach) => { reaches.push(reach); return processes; };
    const place = { rootDir: '/work', hides: ['~/clients'] };
    await runCommand(place, 'ls', { workspace: 'shop', subPath: 'shop/src', confined });
    await runCommand(place, 'ls', { subPath: 'shop/src', confined });
    await runCommand(place, 'ls', { confined });
    expect(reaches).toEqual(['/work/shop', '/work/shop/src', '/work'].map((workspace) => ({ workspace, within: '/work', hides: ['~/clients'] })));
    expect(processes.ran.map((run) => run.cwd)).toEqual(['/work/shop/src', '/work/shop/src', '/work']);
  });

  it('is not run, and says why, when it cannot be confined', async () => {
    const result = await runCommand({ rootDir: mkdtempSync(path.join(tmpdir(), 'unconfined-')), hides: [] }, 'echo ran', { confined: confinedOver(recordingProcesses(() => undefined)) });
    expect(result).toMatchObject({ stdout: '', exitCode: 127 });
    expect(result.stderr).toContain('bubblewrap is not installed on this machine, and Koala starts nothing for an agent without it');
  });
});

describe('the Koala this machine holds', () => {
  it('is the install it was told to hold, ready when it was said ready, kept across the agent\'s restarts in a file of its own until it is let go, through a run that can be stopped as through the host itself', async () => {
    const koalaHere = path.join(mkdtempSync(path.join(tmpdir(), 'koala-here-')), 'nested', 'koala-here');
    const host = hostCluster(async () => undefined, { koalaHere });
    const run = stoppableHost(host, new AbortController().signal);

    expect(await run.holdsKoala()).toBe(false);
    await run.holdKoala('inst-1', 'install-2', '2026-12-18T10:00:00.000Z');
    expect(await hostCluster(async () => undefined, { koalaHere }).heldKoala()).toEqual({ instanceId: 'inst-1', installId: 'install-2', readyAt: '2026-12-18T10:00:00.000Z' });
    await host.holdKoala('inst-1', 'install-3');
    expect(await run.heldKoala()).toEqual({ instanceId: 'inst-1', installId: 'install-3' });
    await run.letKoalaGo();
    expect(await host.holdsKoala()).toBe(false);
  });
});

describe("a model's command on this machine", () => {
  it('runs in a login shell, in the folder it asked for inside the machine root, as a group', async () => {
    const processes = recordingProcesses(() => ({ stdout: 'built\n' }));
    const driver = createLocalFsDriver({ rootDir: '/home/person', deviceId: 'desk', hides: async () => [], confined: () => processes });
    expect(await driver.exec({ command: 'make', cwd: 'project' })).toEqual({ stdout: 'built\n', stderr: '', exitCode: 0 });
    expect(processes.recorded[0]).toMatchObject({ run: { command: '/bin/bash', args: ['-lc', 'make'], cwd: '/home/person/project' }, io: { group: true } });
  });

  it('is let reach only the run\'s own folder, wherever in it the command starts', async () => {
    const reaches: Reach[] = [];
    const confined: Confined = (reach) => { reaches.push(reach); return recordingProcesses(() => ({ code: 0 })); };
    await createLocalFsDriver({ rootDir: '/home/person', deviceId: 'desk', scope: { path: 'shop' }, hides: async () => ['~/clients'], confined }).exec({ command: 'make', cwd: 'src' });
    expect(reaches).toEqual([{ workspace: '/home/person/shop', within: '/home/person', hides: ['~/clients'] }]);
  });
});
