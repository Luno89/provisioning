import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runKept } from './kept-run.js';

const node = (script: string): { command: string; args: string[] } => ({ command: process.execPath, args: ['-e', script] });

describe('a run that keeps its log', () => {
  it('keeps what a failing run said, and how it ended', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'kept-run-')), 'run.log');
    const ended = await runKept({ ...node('console.log("step one"); console.error("boom"); process.exit(3)'), log, wrapper: new EventEmitter(), env: {} });
    expect(ended.code).toBe(3);
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('step one');
    expect(kept).toContain('boom');
    expect(ended.lastLines).toContain('boom');
  });

  it('records a run stopped by a signal as stopped, with its last lines', async () => {
    const log = join(mkdtempSync(join(tmpdir(), 'kept-run-')), 'run.log');
    const wrapper = new EventEmitter();
    const ran = runKept({ ...node('process.on("SIGTERM",()=>process.exit(0)); console.log("working on it"); setInterval(()=>{},1000)'), log, wrapper, env: {}, onStarted: () => undefined });
    await new Promise<void>((done) => { const watch = setInterval(() => { try { if (readFileSync(log, 'utf8').includes('working on it')) { clearInterval(watch); done(); } } catch { return; } }, 20); });
    wrapper.emit('SIGTERM');
    const ended = await ran;
    expect(ended.stoppedBy).toBe('SIGTERM');
    expect(ended.lastLines).toContain('working on it');
  });
});
