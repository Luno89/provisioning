import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cleanedLines, runKept } from './kept-run.js';

const node = (script: string): { command: string; args: string[] } => ({ command: process.execPath, args: ['-e', script] });
const logIn = (): string => join(mkdtempSync(join(tmpdir(), 'kept-run-')), 'run.log');

describe('a run that keeps its log', () => {
  it('keeps what a failing run said, and how it ended', async () => {
    const log = logIn();
    const ended = await runKept({ ...node('console.log("step one"); console.error("boom"); process.exit(3)'), log, wrapper: new EventEmitter(), env: {} });
    expect(ended.code).toBe(3);
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('step one');
    expect(kept).toContain('boom');
    expect(ended.lastLines).toContain('boom');
  });

  it('records a run stopped by a signal as stopped, with its last lines', async () => {
    const log = logIn();
    const wrapper = new EventEmitter();
    let heard: () => void = () => undefined;
    const said = new Promise<void>((done) => { heard = done; });
    const ran = runKept({ ...node('process.on("SIGTERM",()=>process.exit(0)); console.log("working on it"); setInterval(()=>{},1000)'), log, wrapper, env: {}, onLine: (line) => { if (line.includes('working on it')) heard(); } });
    await said;
    wrapper.emit('SIGTERM');
    const ended = await ran;
    expect(ended.stoppedBy).toBe('SIGTERM');
    expect(ended.lastLines).toContain('working on it');
  });

  it('gives the suite a terminal, so its live progress and colour stay, and keeps the log free of escape codes', async () => {
    const log = logIn();
    const ended = await runKept({ ...node('console.log(process.stdout.isTTY ? "terminal \\x1b[31mred\\x1b[0m " + process.stdout.columns : "pipe")'), log, wrapper: new EventEmitter(), env: {} });
    expect(ended.code).toBe(0);
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('terminal red');
    expect(kept).not.toContain('\u001b');
    expect(kept).not.toContain('\r');
  });

  it('keeps a secret out of the log', async () => {
    const log = logIn();
    await runKept({ ...node('console.log("token is hunter2hunter2 ok")'), log, wrapper: new EventEmitter(), env: {}, secrets: ['hunter2hunter2'] });
    const kept = readFileSync(log, 'utf8');
    expect(kept).not.toContain('hunter2hunter2');
    expect(kept).toContain('token is');
  });

  it('says on a console that is not a terminal, as a gate step\'s log is, only what it keeps: no secret, no sign-in code, no escape codes', async () => {
    const written: string[] = [];
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { written.push(String(chunk)); return true; });
    try {
      await runKept({ ...node('console.log("token is hunter2hunter2 at \\x1b[31mhttp://root.test/auth/login?code=made-up-value-0123456789\\x1b[0m")'), log: logIn(), wrapper: new EventEmitter(), env: {}, secrets: ['hunter2hunter2'] });
    } finally {
      out.mockRestore();
    }
    const said = written.join('');
    expect(said).toContain('http://root.test/auth/login?code=<hidden>');
    expect(said).not.toMatch(/hunter2hunter2|made-up-value|\u001b/);
  });

  it('keeps what an address carries to sign someone in out of the log and out of what it hands on, line by line', async () => {
    const log = logIn();
    const heard: string[] = [];
    await runKept({ ...node('console.log("the page is at http://root.test/auth/login?code=made-up-value-0123456789&iss=root")'), log, wrapper: new EventEmitter(), env: {}, onLine: (line) => { heard.push(line); } });
    const kept = readFileSync(log, 'utf8');
    expect(kept).toContain('the page is at http://root.test/auth/login?code=<hidden>&iss=root');
    expect(`${kept}${heard.join('\n')}`).not.toContain('made-up-value');
  });
});

describe('cleaning what a terminal says for a log', () => {
  it('strips escape codes and carriage returns, line by line, across chunks', () => {
    const clean = cleanedLines();
    expect(clean.push('one \u001b[3')).toEqual([]);
    expect(clean.push('1mred\u001b[0m\r\ntwo\rthree\n')).toEqual(['one red', 'two', 'three']);
    expect(clean.end()).toEqual([]);
    expect(clean.push('rest')).toEqual([]);
    expect(clean.end()).toEqual(['rest']);
  });
});
