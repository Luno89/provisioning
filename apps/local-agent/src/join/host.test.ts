import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordingProcesses, type RecordingProcesses } from '@koala/engine-core/testing/processes';
import { commandsOver } from '@koala/provision';
import { accountGroup, localJoinHost, stopsOnSignals } from './host.js';

describe('the agent stopping on a signal', () => {
  const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const listening = () => Object.fromEntries(SIGNALS.map((signal) => [signal, process.listeners(signal)]));

  it('stops on Ctrl-C, on systemd stopping it and on its terminal closing, naming the signal, and listens for none of them once released', () => {
    const before = listening();
    const heard: string[] = [];
    const release = stopsOnSignals((signal) => heard.push(signal));
    for (const signal of SIGNALS) {
      const added = process.listeners(signal).filter((listener) => !before[signal]!.includes(listener));
      expect(added).toHaveLength(1);
      (added[0] as () => void)();
    }
    expect(heard).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
    release();
    expect(listening()).toEqual(before);
  });
});

describe('the files the join keeps on the person\'s own machine', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'join-host-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const host = () => localJoinHost({ env: {}, machineRoot: '/', user: { uid: 1000, name: 'ada', group: 'ada', home: dir }, hostname: 'desk' });
  const following = (streams: RecordingProcesses) => localJoinHost({ env: {}, machineRoot: '/', user: { uid: 1000, name: 'ada', group: 'ada', home: dir }, hostname: 'desk', streams });

  it('writes a setting whole and readable by the person alone, even over one that was readable by everyone', async () => {
    const file = path.join(dir, '.config', 'koala', 'machine.json');
    await host().writeOwn(file, 'old', 0o644);
    await host().writeOwn(file, '{"key":"secret"}', 0o600);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).toBe('{"key":"secret"}');
    expect(readdirSync(path.dirname(file))).toEqual(['machine.json']);
  });

  it('gives the join a scratch folder of its own and leaves nothing of it once removed', async () => {
    const first = await host().scratch();
    const second = await host().scratch();
    expect(first.dir).not.toBe(second.dir);
    writeFileSync(path.join(first.dir, 'k3s-config.yaml'), 'staged');
    await first.remove();
    expect(existsSync(first.dir)).toBe(false);
    expect(existsSync(second.dir)).toBe(true);
    await second.remove();
    expect(existsSync(second.dir)).toBe(false);
  });

  it('writes a file others read with the mode asked for over one that had another', async () => {
    const file = path.join(dir, 'koala-agent.service');
    writeFileSync(file, 'old', { mode: 0o600 });
    await host().writeOwn(file, '[Unit]', 0o644);
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(readFileSync(file, 'utf8')).toBe('[Unit]');
  });


  it('follows a program, hearing what it prints as it prints it, until it ends saying why', async () => {
    const processes = recordingProcesses((run) => (run.command === 'tailscale' ? { stdout: '{"State":6}\n', stderr: 'tailscaled is not running', code: 1 } : undefined));
    const heard: string[] = [];
    const watch = await following(processes).follow('tailscale', ['debug', 'watch-ipn'], (chunk) => heard.push(chunk));
    expect(await watch.ended).toEqual({ code: 1, stderr: 'tailscaled is not running' });
    expect(heard).toEqual(['{"State":6}\n']);
    expect(processes.ran.map((run) => [run.command, ...(run.args ?? [])].join(' '))).toEqual(['tailscale debug watch-ipn']);
  });

  it('stops following a program that would print forever', async () => {
    const processes = recordingProcesses(() => ({ stdout: '{"State":2}\n', runsUntilStopped: true }));
    const watch = await following(processes).follow('tailscale', ['debug', 'watch-ipn'], () => undefined);
    watch.stop();
    expect((await watch.ended).code).not.toBe(0);
  });
});

describe('the group the join gives this machine\'s kubeconfig', () => {
  it('is the person\'s own account group, not the group the shell that ran the join was switched to', async () => {
    const processes = recordingProcesses((run) => {
      if (run.command !== 'id') return undefined;
      return { stdout: (run.args ?? []).join(' ') === '-gn luno' ? 'luno\n' : 'docker\n' };
    });
    expect(await accountGroup(commandsOver(processes), 'luno')).toBe('luno');
  });
});
