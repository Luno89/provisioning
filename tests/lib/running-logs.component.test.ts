import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RunTracker } from './running-logs.js';

describe('the logs of runs in flight', () => {
  it('reaches a world holder that is a real child, marks its evidence failing and foots its log', async () => {
    const tracker = new RunTracker();
    const folder = mkdtempSync(join(tmpdir(), 'running-logs-'));
    const log = join(folder, 'world.log');
    const evidence = join(folder, 'world');
    const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM",()=>{console.log("holder let go");process.exit(130)});console.log("holding");setInterval(()=>{},1000)'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const holding = new Promise<void>((done) => { child.stdout.once('data', () => { done(); }); });
    const ended = new Promise<number | null>((done) => { child.once('exit', (code) => { done(code); }); });
    writeFileSync(log, '10:00:00 world is building\n');
    tracker.trackChild(log, child, evidence);
    await holding;
    tracker.stopAll('SIGTERM');
    expect(await ended).toBe(130);
    expect(readFileSync(log, 'utf8')).toContain('stopped by SIGTERM');
    expect(existsSync(join(evidence, 'failing'))).toBe(true);
  });
});
