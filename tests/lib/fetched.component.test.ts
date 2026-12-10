import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';

const FETCHED = resolve(import.meta.dirname, '..', '..', 'scripts', 'lib', 'fetched.sh');

const servers: Array<Server | TcpServer> = [];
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

const BODY = 'the pinned file, which comes in two halves over a link that drops';

async function listening(server: Server | TcpServer): Promise<number> {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

async function cutHalfway(answerResumed: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ url: string; ranges: Array<string | undefined> }> {
  const ranges: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    ranges.push(req.headers.range);
    if (ranges.length === 1) {
      res.writeHead(200, { 'content-length': BODY.length });
      res.write(BODY.slice(0, 20), () => { req.socket.destroy(); });
      return;
    }
    answerResumed(req, res);
  });
  return { url: `http://127.0.0.1:${await listening(server)}/node.tar.gz`, ranges };
}

const fetch = (url: string, out: string, env: NodeJS.ProcessEnv = process.env): Promise<{ code: number | null; said: string }> => new Promise((done) => {
  const child = spawn('sh', ['-c', `. "${FETCHED}" && fetched "$0" "$1"`, url, out], { stdio: ['ignore', 'pipe', 'pipe'], env });
  let said = '';
  child.stdout.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  child.on('exit', (code) => done({ code, said }));
});

async function fetchedWhole(url: string, into: string): Promise<{ code: number | null; said: string }> {
  const out = join(into, 'node.tar.gz');
  const ran = await fetch(url, out);
  expect(ran.code, ran.said).toBe(0);
  expect(readFileSync(out, 'utf8')).toBe(BODY);
  return ran;
}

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

  it('carries on a download cut off halfway from where it stopped, saying so, rather than from the beginning', async () => {
    const host = await cutHalfway((req, res) => {
      const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
      res.writeHead(206, { 'content-range': `bytes ${from}-${BODY.length - 1}/${BODY.length}`, 'content-length': BODY.length - from });
      res.end(BODY.slice(from));
    });
    const ran = await fetchedWhole(host.url, folder());
    expect(host.ranges).toEqual([undefined, 'bytes=20-']);
    expect(ran.said).toMatch(/node\.tar\.gz: the connection to it was cut off \(curl 18\); it carries on from byte 20; asking again in \d+ s/);
  });

  it('starts again from the beginning when the host cannot carry on a download, saying why', async () => {
    const host = await cutHalfway((_req, res) => {
      res.writeHead(200, { 'content-length': BODY.length });
      res.end(BODY);
    });
    const ran = await fetchedWhole(host.url, folder());
    expect(host.ranges).toEqual([undefined, 'bytes=20-', undefined]);
    expect(ran.said).toContain('it cannot carry on a download that was cut off (curl 33), so it starts again from the beginning');
  });

  it('never stops an answer however slowly it comes, and limits only how long a connection takes to open', async () => {
    const bin = join(folder(), 'bin');
    mkdirSync(bin);
    const asked = join(bin, 'asked');
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${asked}'\nprintf 200\n`);
    chmodSync(join(bin, 'curl'), 0o755);
    const ran = await fetch('https://nodejs.org/dist/node.tar.gz', join(folder(), 'node.tar.gz'), { ...process.env, PATH: `${bin}:${process.env.PATH}` });
    expect(ran.code, ran.said).toBe(0);
    const args = readFileSync(asked, 'utf8').split('\n');
    expect(args).toContain('--connect-timeout');
    for (const limit of ['--speed-limit', '--speed-time', '-y', '-Y', '-m', '--max-time']) expect(args, `curl is given ${limit}`).not.toContain(limit);
  });

  it('asks again when the connection is cut off during the TLS handshake, and stops, naming why, when the handshake itself is refused', async () => {
    let connections = 0;
    const server = createTcpServer((socket) => {
      connections += 1;
      socket.on('error', () => undefined);
      socket.once('data', () => {
        if (connections === 1) socket.resetAndDestroy();
        else socket.end('HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n');
      });
    });
    const url = `https://127.0.0.1:${await listening(server)}/provider.zip`;
    const out = join(folder(), 'provider.zip');
    const ran = await fetch(url, out);
    expect(ran.code).not.toBe(0);
    expect(connections).toBe(2);
    expect(ran.said).toMatch(/provider\.zip: the connection to it was cut off during the TLS handshake \(curl 35\); asking again in \d+ s/);
    expect(ran.said).toMatch(/provider\.zip refused the TLS handshake, which asking again will not change: .*wrong version number.* \(curl 35\)/);
    expect(existsSync(out)).toBe(false);
  });
});
