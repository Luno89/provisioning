import { describe, expect, it } from 'vitest';
import { nopasswdCommandsIn } from './k3s.js';

describe('parsing NOPASSWD rules from sudo -l', () => {
  it('reads commands allowed as root or ALL, across continuation lines and extra tags', () => {
    const out = [
      'User ada may run the following commands on desk:',
      '    (ALL : ALL) ALL',
      '    (root) NOPASSWD: /usr/bin/systemctl start k3s, \\',
      '        SETENV: /usr/bin/systemctl stop k3s',
    ].join('\n');
    expect(nopasswdCommandsIn(out)).toEqual(new Set([
      '/usr/bin/systemctl start k3s',
      '/usr/bin/systemctl stop k3s',
    ]));
  });

  it('reads a rule sudo wrapped at its width without a backslash, a command split across the wrap included', () => {
    const out = [
      'User ada may run the following commands on desk:',
      '    (ALL) ALL',
      '    (root) NOPASSWD: /usr/bin/systemctl start k3s, /usr/bin/systemctl stop k3s,',
      '        /usr/local/bin/k3s-killall.sh,',
      '        /usr/local/lib/koala/machine-uninstall.sh,',
      '        /usr/local/lib/koala/machine-k3s-reset.sh, /usr/bin/journalctl --unit',
      '        k3s --follow --lines 1 --output json --no-pager',
    ].join('\n');
    expect(nopasswdCommandsIn(out)).toEqual(new Set([
      '/usr/bin/systemctl start k3s',
      '/usr/bin/systemctl stop k3s',
      '/usr/local/bin/k3s-killall.sh',
      '/usr/local/lib/koala/machine-uninstall.sh',
      '/usr/local/lib/koala/machine-k3s-reset.sh',
      '/usr/bin/journalctl --unit k3s --follow --lines 1 --output json --no-pager',
    ]));
  });

  it('accepts unconditional NOPASSWD ALL for root or ALL', () => {
    const out = [
      'User ada may run the following commands on desk:',
      '    (ALL : ALL) NOPASSWD: ALL',
    ].join('\n');
    expect(nopasswdCommandsIn(out).has('ALL')).toBe(true);
  });

  it('ignores NOPASSWD rules whose runas user cannot run as root', () => {
    const out = [
      'User ada may run the following commands on desk:',
      '    (postgres) NOPASSWD: ALL',
      '    (nobody : nogroup) NOPASSWD: /usr/bin/systemctl start k3s',
    ].join('\n');
    expect(nopasswdCommandsIn(out)).toEqual(new Set());
  });

  it('stops counting commands as NOPASSWD once PASSWD appears later on the same rule', () => {
    const out = [
      'User ada may run the following commands on desk:',
      '    (root) NOPASSWD: /usr/bin/true, PASSWD: /usr/bin/false, /usr/bin/systemctl start k3s',
    ].join('\n');
    expect(nopasswdCommandsIn(out)).toEqual(new Set(['/usr/bin/true']));
  });

  it('does not treat NOPASSWD ALL as matching when the rule also negates a command', () => {
    const out = [
      'User ada may run the following commands on desk:',
      '    (root) NOPASSWD: ALL, !/usr/bin/systemctl start k3s',
    ].join('\n');
    expect(nopasswdCommandsIn(out).has('ALL')).toBe(false);
  });
});
