import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { keepRunningVms, keepVmEvidence, lastLines, outcomeOf, outcomeText } from './failure-evidence.js';

const vmFolder = (): { vms: string; vm: string } => {
  const vms = mkdtempSync(join(tmpdir(), 'evidence-vms-'));
  const vm = join(vms, 'disposable-vm-root-abc123');
  mkdirSync(vm);
  writeFileSync(join(vm, 'serial.log'), 'booting\nkernel panic\n');
  writeFileSync(join(vm, 'id_ed25519'), 'KEY');
  writeFileSync(join(vm, 'vm.json'), JSON.stringify({ name: 'root', port: 2222, username: 'ubuntu' }));
  return { vms, vm };
};

describe('what a failed run keeps of each VM', () => {
  it('copies the serial log and reads the journal and pod events over ssh', async () => {
    const { vm } = vmFolder();
    const keep = mkdtempSync(join(tmpdir(), 'evidence-keep-'));
    const asked: string[] = [];
    await keepVmEvidence(vm, keep, async (target, command) => {
      asked.push(`${target.port}:${target.user}:${command}`);
      return command.includes('journalctl') ? 'journal line' : 'pod event line';
    });
    const kept = join(keep, 'disposable-vm-root-abc123');
    expect(readFileSync(join(kept, 'serial.log'), 'utf8')).toContain('kernel panic');
    expect(readFileSync(join(kept, 'journal.log'), 'utf8')).toBe('journal line');
    expect(readFileSync(join(kept, 'pod-events.log'), 'utf8')).toBe('pod event line');
    expect(asked.every((one) => one.startsWith('2222:ubuntu:'))).toBe(true);
  });

  it('says why a journal could not be read, in the file, and still keeps the serial log', async () => {
    const { vm } = vmFolder();
    const keep = mkdtempSync(join(tmpdir(), 'evidence-keep-'));
    await keepVmEvidence(vm, keep, async () => { throw new Error('connection refused'); });
    const kept = join(keep, 'disposable-vm-root-abc123');
    expect(readFileSync(join(kept, 'journal.log'), 'utf8')).toBe('could not be collected: connection refused\n');
    expect(readFileSync(join(kept, 'pod-events.log'), 'utf8')).toBe('could not be collected: connection refused\n');
    expect(readFileSync(join(kept, 'serial.log'), 'utf8')).toContain('booting');
  });

  it('never copies the ssh key into what it keeps', async () => {
    const { vm } = vmFolder();
    const keep = mkdtempSync(join(tmpdir(), 'evidence-keep-'));
    await keepVmEvidence(vm, keep, async () => 'x');
    expect(readdirSync(join(keep, 'disposable-vm-root-abc123')).sort()).toEqual(['journal.log', 'pod-events.log', 'serial.log']);
  });

  it('keeps every VM still on disk in a folder', async () => {
    const { vms } = vmFolder();
    mkdirSync(join(vms, 'unrelated'));
    const keep = mkdtempSync(join(tmpdir(), 'evidence-keep-'));
    await keepRunningVms(vms, keep, async () => 'x');
    expect(readdirSync(keep)).toEqual(['disposable-vm-root-abc123']);
  });

  it('keeps nothing, and says nothing is wrong, where no VM folder exists', async () => {
    const keep = mkdtempSync(join(tmpdir(), 'evidence-keep-'));
    await keepRunningVms(join(keep, 'missing'), keep, async () => 'x');
    expect(readdirSync(keep)).toEqual([]);
  });
});

describe('how a run ended', () => {
  it('is stopped, with its last lines, when a stop reached it, even if it then exited with a code', () => {
    const outcome = outcomeOf({ code: 1, signal: null, stoppedBy: 'SIGTERM' }, ['a', 'b']);
    expect(outcome).toEqual({ outcome: 'stopped', why: 'stopped by SIGTERM', lastLines: ['a', 'b'] });
  });

  it('is stopped when the suite itself died of a signal', () => {
    expect(outcomeOf({ code: null, signal: 'SIGKILL' }, []).outcome).toBe('stopped');
  });

  it('is failed with its exit code, and passed on 0', () => {
    expect(outcomeOf({ code: 3, signal: null }, ['x'])).toEqual({ outcome: 'failed', why: 'exited with code 3', lastLines: ['x'] });
    expect(outcomeOf({ code: 0, signal: null }, ['x']).outcome).toBe('passed');
  });

  it('is said with its last lines', () => {
    expect(outcomeText({ outcome: 'stopped', why: 'stopped by SIGINT', lastLines: ['one', 'two'] })).toBe('stopped: stopped by SIGINT\nlast lines:\none\ntwo\n');
  });

  it('takes the last lines of a log, without empty ones', () => {
    expect(lastLines('a\nb\n\nc\n', 2)).toEqual(['b', 'c']);
  });
});
