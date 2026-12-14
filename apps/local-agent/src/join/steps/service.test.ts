import { describe, expect, it } from 'vitest';
import type { Command } from '@koala/provision';
import { BUNDLE_FILE, LAUNCHD_LABEL } from '../../self-update.js';
import { AGENT_DIR, HOME, joinWorld, NODE } from '../../testing/join-world.js';
import type { JoinContext } from '../context.js';
import { activeSince, launchdServiceStep, plistFile, plistText, unitText } from './service.js';

const MACHINE_FILE = `${HOME}/.config/koala/machine.json`;

function mac(started = 'Fri Dec  4 11:00:00 2026') {
  const launchd = { loaded: false, started };
  const world = joinWorld({
    platform: 'darwin',
    uid: 501,
    files: { [`${AGENT_DIR}/${BUNDLE_FILE}`]: `${'a'.repeat(64)}\n`, [MACHINE_FILE]: '{"deviceId":"device-1"}' },
    refuse: (command: Command) => {
      const args = command.args ?? [];
      if (command.command === 'ps') return { stdout: `${launchd.started}\n` };
      if (command.command !== 'launchctl') return undefined;
      if (args[0] === 'print') return launchd.loaded ? { stdout: '{\n\tstate = running\n\tpid = 4242\n}\n' } : { code: 113, stdout: 'Could not find service' };
      launchd.loaded = args[0] === 'bootstrap';
      return {};
    },
  });
  const ctx = { host: world.host, commands: world.commands, agentDir: AGENT_DIR, node: NODE, folder: `${HOME}/koala`, agentPath: `/usr/bin:${HOME}/.local/bin` } as unknown as JoinContext;
  const lines: string[] = [];
  const progress = { line: (line: string) => { lines.push(line); } };
  const launchctl = () => world.ran().filter((ran) => ran.startsWith('launchctl ') && !ran.startsWith('launchctl print'));
  return { world, ctx, launchd, lines, progress, launchctl };
}

describe('the machine agent as a launchd service on a Mac', () => {
  it('is not started until Koala wrote its plist', async () => {
    const machine = mac();
    expect(await launchdServiceStep.check(machine.ctx)).toEqual({ done: false, why: `${plistFile(machine.ctx)} is not what Koala writes` });
  });

  it('writes its plist, starts it under launchd, and then finds it started on this join\'s settings', async () => {
    const machine = mac();
    await launchdServiceStep.apply(machine.ctx, machine.progress);
    expect(machine.world.files.get(plistFile(machine.ctx))).toBe(plistText(machine.ctx));
    expect(machine.world.modes.get(plistFile(machine.ctx))).toBe(0o644);
    expect(machine.launchctl()).toEqual([`launchctl bootstrap gui/501 ${plistFile(machine.ctx)}`]);
    expect(machine.lines).toContain(`running as ${LAUNCHD_LABEL} (its log is ~/Library/Logs/koala-machine.log)`);
    expect(await launchdServiceStep.check(machine.ctx)).toEqual({ done: true });
  });

  it('takes out the agent launchd already runs before starting it again', async () => {
    const machine = mac();
    machine.launchd.loaded = true;
    await launchdServiceStep.apply(machine.ctx, machine.progress);
    expect(machine.launchctl()).toEqual([`launchctl bootout gui/501 ${plistFile(machine.ctx)}`, `launchctl bootstrap gui/501 ${plistFile(machine.ctx)}`]);
    expect(machine.launchd.loaded).toBe(true);
  });

  it('is started again when it runs on settings other than the ones this join wrote', async () => {
    const machine = mac();
    await launchdServiceStep.apply(machine.ctx, machine.progress);
    machine.world.files.set(MACHINE_FILE, '{"deviceId":"device-2"}');
    expect(await launchdServiceStep.check(machine.ctx)).toEqual({ done: false, why: `${LAUNCHD_LABEL} runs on settings other than the ones this join wrote` });
  });

  it('is started again when launchd does not run it', async () => {
    const machine = mac();
    await launchdServiceStep.apply(machine.ctx, machine.progress);
    machine.launchd.loaded = false;
    expect(await launchdServiceStep.check(machine.ctx)).toEqual({ done: false, why: `${LAUNCHD_LABEL} is not running` });
  });

  it('is started again when it names no time it started', async () => {
    const machine = mac('');
    await launchdServiceStep.apply(machine.ctx, machine.progress);
    expect(await launchdServiceStep.check(machine.ctx)).toEqual({ done: false, why: `${LAUNCHD_LABEL} names no time it started` });
  });

  it('is started again when it runs the agent from before this one was installed', async () => {
    const machine = mac('Wed Dec 31 00:00:00 1969');
    await launchdServiceStep.apply(machine.ctx, machine.progress);
    expect(await launchdServiceStep.check(machine.ctx)).toEqual({ done: false, why: `${LAUNCHD_LABEL} runs the agent from before this one was installed` });
  });
});

describe('when the machine\'s service last started, as systemctl says it', () => {
  it('reads the UTC time systemd 247 and later print, in seconds', () => {
    expect(activeSince('Mon 2026-11-30 17:51:02 UTC')).toBe(Date.UTC(2026, 10, 30, 17, 51, 2) / 1000);
  });

  it('is unknown when systemd names no time', () => {
    expect(activeSince('')).toBeUndefined();
    expect(activeSince('n/a')).toBeUndefined();
  });
});

describe('how the machine\'s service runs its agent', () => {
  const ctx = { node: '/k/node', agentDir: '/k/machine', folder: '/home/bo/koala', agentPath: '/usr/bin:/home/bo/.local/bin', host: { home: '/home/bo', env: { PATH: '/usr/bin' } } } as unknown as JoinContext;

  it('runs Node trusting the authorities the machine trusts, so a Koala whose certificate the machine was told to trust is reached', () => {
    expect(unitText(ctx)).toContain('ExecStart=/k/node --use-system-ca /k/machine/agent.mjs');
    expect(plistText(ctx)).toContain('<string>/k/node</string><string>--use-system-ca</string><string>/k/machine/agent.mjs</string>');
  });

  it('runs it on the folders the join found coding agents in, not only the join shell\'s, under systemd and launchd alike', () => {
    expect(unitText(ctx)).toContain('Environment=PATH=/usr/bin:/home/bo/.local/bin\n');
    expect(plistText(ctx)).toContain('<key>PATH</key><string>/usr/bin:/home/bo/.local/bin</string>');
  });
});
