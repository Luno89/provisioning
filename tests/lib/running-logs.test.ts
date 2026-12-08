import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { endedFooter, RunTracker } from './running-logs.js';

const logIn = (text: string): string => {
  const log = join(mkdtempSync(join(tmpdir(), 'running-logs-')), 'a.log');
  writeFileSync(log, text);
  return log;
};

describe('the logs of runs in flight', () => {
  it('stops every run in flight and writes into its log that it was stopped, with its last lines', () => {
    const tracker = new RunTracker();
    const log = logIn('10:00:00 first\n10:00:01 second\n');
    const stopped: string[] = [];
    const done = tracker.track(log, { stop: (signal) => { stopped.push(String(signal)); } });
    tracker.stopAll('SIGTERM');
    expect(stopped).toEqual(['SIGTERM']);
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('stopped: stopped by SIGTERM');
    expect(kept).toContain('10:00:01 second');
    done();
    tracker.stopAll('SIGTERM');
    expect(stopped).toEqual(['SIGTERM']);
  });

  it('closes a log with how the run ended', () => {
    const log = logIn('10:00:00 boom\n');
    appendFileSync(log, endedFooter(log, 2, null));
    expect(readFileSync(log, 'utf8')).toContain('failed: exited with code 2');
  });

  it('remembers a stop, so no later round starts, and not before one', () => {
    const tracker = new RunTracker();
    expect(tracker.stoppedBy()).toBeUndefined();
    tracker.stopAll('SIGINT');
    expect(tracker.stoppedBy()).toBe('SIGINT');
  });
});
