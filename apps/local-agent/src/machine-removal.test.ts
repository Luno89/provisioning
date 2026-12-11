import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Processes } from '@koala/engine-core/processes';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { K3S_RESET, K3S_UNINSTALL, type ClusterHost } from './machine-cluster.js';
import { configFile } from './machine-config.js';
import { removeThisMachine, rootRemoval, serviceFiles, startOver, stopServiceCommands, type RootRemovalSteps } from './machine-removal.js';

const machineWith = (k3s: { before: boolean; after: boolean }) => {
  const host = mock<ClusterHost>();
  let present = k3s.before;
  host.exists.calledWith(K3S_UNINSTALL).mockImplementation(async () => present);
  host.run.mockImplementation(async (file, args) => {
    if (file !== 'sudo' || args.join(' ') !== `-n ${K3S_UNINSTALL}`) throw new Error(`unexpected ${file} ${args.join(' ')}`);
    present = k3s.after;
    return '';
  });
  return host;
};

describe('removing this machine, as root asks or as the reset does', () => {
  it('uninstalls its k3s, with everything Koala ran on it, then forgets the machine', async () => {
    const host = machineWith({ before: true, after: false });
    const forget = vi.fn(async () => undefined);
    await removeThisMachine(host, forget, () => undefined);
    expect(host.run).toHaveBeenCalledWith('sudo', ['-n', K3S_UNINSTALL]);
    expect(host.letKoalaGo).toHaveBeenCalledOnce();
    expect(forget).toHaveBeenCalledOnce();
  });

  it('forgets the machine but says so when its k3s is still there', async () => {
    const host = machineWith({ before: true, after: true });
    const forget = vi.fn(async () => undefined);
    await expect(removeThisMachine(host, forget, () => undefined)).rejects.toThrow(`k3s is still on this machine: ${K3S_UNINSTALL} did not remove it`);
    expect(forget).toHaveBeenCalledOnce();
  });

  it('forgets a machine that never had a k3s of Koala\'s', async () => {
    const host = machineWith({ before: false, after: false });
    const forget = vi.fn(async () => undefined);
    await removeThisMachine(host, forget, () => undefined);
    expect(host.run).not.toHaveBeenCalled();
    expect(forget).toHaveBeenCalledOnce();
  });
});

const resettable = async (has: boolean, mesh: { loggedOut: boolean } = { loggedOut: false }) => {
  const host = mock<ClusterHost>();
  const ran: string[] = [];
  host.exists.calledWith(K3S_RESET).mockResolvedValue(has);
  host.run.mockImplementation(async (file, args) => {
    if (file === 'tailscale' && args.join(' ') === 'debug prefs') return JSON.stringify({ LoggedOut: mesh.loggedOut, WantRunning: !mesh.loggedOut, OperatorUser: 'luno' });
    ran.push([file, ...args].join(' '));
    return '';
  });
  const config = await mkdtemp(path.join(os.tmpdir(), 'koala-start-over-'));
  const env = { XDG_CONFIG_HOME: config };
  await mkdir(path.dirname(configFile(env)), { recursive: true });
  await writeFile(configFile(env), '{"deviceId":"desk"}');
  const processes = { run: async (command: { command: string; args?: readonly string[] }) => { ran.push([command.command, ...(command.args ?? [])].join(' ')); return { code: 0, stdout: '', stderr: '' }; } } as unknown as Processes;
  return { host, ran, env, processes, settingsKept: () => existsSync(configFile(env)), done: () => rm(config, { recursive: true, force: true }) };
};

describe('starting this machine over, as dev\'s reset does, without a password', () => {
  it('empties its cluster, keeping k3s installed, leaves the private network keeping the person as Tailscale\'s operator so the next join asks no password, and forgets the machine: its settings gone and its service stopped', async () => {
    const machine = await resettable(true);
    try {
      await startOver(machine.host, () => undefined, machine.env, machine.processes);
      expect(machine.ran).toEqual([`sudo -n ${K3S_RESET}`, 'tailscale down', 'systemctl --user disable --now koala-machine.service']);
      expect(machine.host.wanted).toHaveBeenCalledWith(false);
      expect(machine.host.letKoalaGo).toHaveBeenCalledOnce();
      expect(machine.settingsKept()).toBe(false);
    } finally {
      await machine.done();
    }
  });

  it('leaves the private network alone when this machine is already signed out of it, which needs no operator', async () => {
    const machine = await resettable(true, { loggedOut: true });
    try {
      await startOver(machine.host, () => undefined, machine.env, machine.processes);
      expect(machine.ran).toEqual([`sudo -n ${K3S_RESET}`, 'systemctl --user disable --now koala-machine.service']);
      expect(machine.settingsKept()).toBe(false);
    } finally {
      await machine.done();
    }
  });

  it('does nothing, saying how, on a machine whose join did not write the way to start its cluster over', async () => {
    const machine = await resettable(false);
    try {
      await expect(startOver(machine.host, () => undefined, machine.env, machine.processes)).rejects.toThrow(`${K3S_RESET} is not on this machine: run the join again, which asks sudo once to write it, or remove the machine instead`);
      expect(machine.ran).toEqual([]);
      expect(machine.settingsKept()).toBe(true);
    } finally {
      await machine.done();
    }
  });
});

describe('a machine removed from Koala', () => {
  it('stops and disables the service the install made, so it is not started again', () => {
    expect(stopServiceCommands('linux', 1000, '/home/a')).toEqual([{ file: 'systemctl', args: ['--user', 'disable', '--now', 'koala-machine.service'] }]);
    expect(stopServiceCommands('darwin', 501, '/Users/a')).toEqual([{ file: 'launchctl', args: ['bootout', 'gui/501', '/Users/a/Library/LaunchAgents/dev.koala.machine.plist'] }]);
    expect(stopServiceCommands('win32', 0, 'C:/a')).toEqual([]);
  });

  it('removes the service files the install wrote', () => {
    expect(serviceFiles('linux', {}, '/home/a')).toEqual(['/home/a/.config/systemd/user/koala-machine.service']);
    expect(serviceFiles('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/a')).toEqual(['/cfg/systemd/user/koala-machine.service']);
    expect(serviceFiles('darwin', {}, '/Users/a')).toEqual(['/Users/a/Library/LaunchAgents/dev.koala.machine.plist']);
  });
});

describe('this machine\'s removal when root asks for it', () => {
  const steps = (given: Partial<RootRemovalSteps> = {}) => {
    const said: string[] = [];
    return { said, removal: rootRemoval({ remove: async () => undefined, stop: async () => undefined, closing: async () => undefined, say: (line) => { said.push(line); }, ...given }) };
  };

  it('still uninstalls when its sessions could not all be closed, saying so', async () => {
    const removed = vi.fn(async () => undefined);
    const { said, removal } = steps({ closing: async () => { throw new Error('a session would not end'); }, remove: removed });
    await removal.onRemoved();
    expect(removed).toHaveBeenCalledOnce();
    expect(said).toEqual(['its sessions could not all be closed before the uninstall: a session would not end']);
  });

  it('says why the uninstall failed and hands the failure on, for root to hear as the problem', async () => {
    const { said, removal } = steps({ remove: async () => { throw new Error('k3s is still on this machine'); } });
    await expect(removal.onRemoved()).rejects.toThrow('k3s is still on this machine');
    expect(said).toEqual(['k3s is still on this machine']);
  });

  it('ends once its service is stopped, and says so when the service would not stop, ending all the same', async () => {
    const { said, removal } = steps({ stop: async () => { throw new Error('systemctl exited 1'); } });
    removal.onRemovedEnd();
    await removal.stopped;
    expect(said).toEqual(['the agent could not stop its own service: systemctl exited 1']);
  });

  it('stops its service and ends, uninstalling nothing, when root no longer knows this machine', async () => {
    const removed = vi.fn(async () => undefined);
    const stopped = vi.fn(async () => undefined);
    const { removal } = steps({ remove: removed, stop: stopped });
    removal.onNotKnown();
    await removal.stopped;
    expect(stopped).toHaveBeenCalledOnce();
    expect(removed).not.toHaveBeenCalled();
  });
});
