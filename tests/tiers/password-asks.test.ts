import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { asksForPassword, ownProgram } from './password-asks.js';

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const asks = (line: string): boolean => {
  const [program = '', ...args] = line.split(' ');
  return asksForPassword(program, args);
};

describe('which commands can ask the person at this computer for their password', () => {
  it.each([
    'sudo -n systemctl start k3s', 'pkexec id', 'su -c id', 'run0 id', 'firewall-cmd --reload',
    'systemctl start k3s', 'systemctl --no-block stop k3s', 'systemctl daemon-reload', 'systemctl enable --now tailscaled',
    'sysctl -w vm.swappiness=1', 'sysctl vm.swappiness=1', 'sysctl -p /etc/sysctl.d/90-koala-inotify.conf', 'sysctl --system',
    'resolvectl show-cache', 'resolvectl flush-caches', 'resolvectl monitor',
    'hostnamectl set-hostname desk', 'timedatectl set-timezone UTC', 'localectl set-locale C', 'loginctl enable-linger ada',
    'systemd-run --unit=x true',
  ])('%s can', (line) => {
    expect(asks(line)).toBe(true);
  });

  it.each([
    'systemctl show k3s --property=ActiveState --value', 'systemctl is-active k3s', 'systemctl status k3s --no-pager', 'systemctl --version',
    'systemctl --user restart koala-machine.service', 'systemctl --user daemon-reload', 'systemd-run --user --collect true',
    'sysctl -n vm.swappiness', 'resolvectl query koala.test', 'resolvectl status', 'hostnamectl status', 'loginctl show-user ada',
    'docker exec machine systemctl start k3s', 'ssh machine sudo id', 'bwrap -- sudo -n id', 'git status',
  ])('%s cannot', (line) => {
    expect(asks(line)).toBe(false);
  });
});

describe('whether a program a test starts is this computer\'s own', () => {
  const folderOf = (...programs: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'password-asks-'));
    made.push(dir);
    for (const program of programs) {
      writeFileSync(join(dir, program), '#!/bin/sh\n');
      chmodSync(join(dir, program), 0o755);
    }
    return dir;
  };

  it('is the first one on PATH: a test\'s own stand-in put before the system\'s is not this computer\'s', () => {
    const standIn = folderOf('env');
    expect(ownProgram('env', { PATH: [standIn, '/usr/bin'].join(delimiter) })).toBeUndefined();
    expect(ownProgram('env', { PATH: ['/usr/bin', standIn].join(delimiter) })).toBe('/usr/bin/env');
  });

  it('passes over a folder or a file nobody can run, as starting it would', () => {
    const dir = folderOf();
    mkdirSync(join(dir, 'env'));
    const unrunnable = folderOf('env');
    chmodSync(join(unrunnable, 'env'), 0o644);
    expect(ownProgram('env', { PATH: [dir, unrunnable, '/usr/bin'].join(delimiter) })).toBe('/usr/bin/env');
  });

  it('follows a link to the system\'s own program, and a program named by its whole path', () => {
    const dir = folderOf();
    symlinkSync('/usr/bin/env', join(dir, 'env'));
    expect(ownProgram('env', { PATH: dir })).toBe(join(dir, 'env'));
    expect(ownProgram('/usr/bin/env', { PATH: dir })).toBe('/usr/bin/env');
    expect(ownProgram(join(folderOf('env'), 'env'), { PATH: '/usr/bin' })).toBeUndefined();
  });

  it('is none when it is not there', () => {
    expect(ownProgram('env', { PATH: folderOf() })).toBeUndefined();
    expect(ownProgram('env', {})).toBeUndefined();
  });
});
