import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';

const FETCHED = resolve(import.meta.dirname, '..', '..', 'scripts', 'lib', 'fetched.sh');

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done)))); });

async function serving(answers: Array<'reset' | number>): Promise<{ url: string; asked: () => number }> {
  let asked = 0;
  const server = createServer((req, res) => {
    const answer = answers[Math.min(asked, answers.length - 1)]!;
    asked += 1;
    if (answer === 'reset') { req.socket.destroy(); return; }
    res.writeHead(answer, { 'content-type': 'application/octet-stream' });
    res.end(answer === 200 ? 'the pinned file' : 'no');
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/provider.zip`, asked: () => asked };
}

const fetch = (url: string, out: string): Promise<{ code: number | null; said: string }> => new Promise((done) => {
  const child = spawn('sh', ['-c', `. "${FETCHED}" && fetched "$0" "$1"`, url, out], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  child.stdout.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  child.on('exit', (code) => done({ code, said }));
});

describe('what the install scripts fetch from the internet', () => {
  const folder = freshPlaces('fetched-');

  it('keeps asking through a connection cut off and an answer it can expect to change, saying each time why, until the file comes', async () => {
    const host = await serving(['reset', 503, 200]);
    const out = join(folder(), 'provider.zip');
    const ran = await fetch(host.url, out);
    expect(ran.code, ran.said).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe('the pinned file');
    expect(host.asked()).toBe(3);
    expect(ran.said).toMatch(/provider\.zip: the connection to it was cut off \(curl \d+\); asking again in \d+ s/);
    expect(ran.said).toMatch(/provider\.zip: it answered 503; asking again in \d+ s/);
  });

  it('stops at once on an answer that will not change, naming it, and leaves no file behind', async () => {
    const host = await serving([404]);
    const out = join(folder(), 'provider.zip');
    const ran = await fetch(host.url, out);
    expect(ran.code).not.toBe(0);
    expect(host.asked()).toBe(1);
    expect(ran.said).toContain(`${host.url} answered 404`);
    expect(existsSync(out)).toBe(false);
  });
});
