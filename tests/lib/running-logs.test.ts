import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { endedFooter, stoppedByNow, stopTracked, trackRun } from './running-logs.js';

describe('the logs of runs in flight', () => {
  it('stops every run in flight and writes into its log that it was stopped, with its last lines', () => {
    const log = join(mkdtempSync(join(tmpdir(), 'running-logs-')), 'a.log');
    writeFileSync(log, '10:00:00 first\n10:00:01 second\n');
    const stopped: string[] = [];
    const done = trackRun(log, { stop: (signal) => { stopped.push(String(signal)); } });
    stopTracked('SIGTERM');
    expect(stopped).toEqual(['SIGTERM']);
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('stopped: stopped by SIGTERM');
    expect(kept).toContain('10:00:01 second');
    done();
    stopTracked('SIGTERM');
    expect(stopped).toEqual(['SIGTERM']);
  });

  it('closes a log with how the run ended', () => {
    const log = join(mkdtempSync(join(tmpdir(), 'running-logs-')), 'b.log');
    writeFileSync(log, '10:00:00 boom\n');
    appendFileSync(log, endedFooter(log, 2, null));
    expect(readFileSync(log, 'utf8')).toContain('failed: exited with code 2');
  });
});

describe('a stop heard', () => {
  it('is remembered, so no later round starts', () => {
    stopTracked('SIGINT');
    expect(stoppedByNow()).toBeDefined();
  });
});
