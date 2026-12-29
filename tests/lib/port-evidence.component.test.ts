import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { againCommand, scanCommand, scanned } from './port-evidence.js';

const open: Server[] = [];

const listening = (): Promise<number> => new Promise((done) => {
  const server = createServer((socket) => { socket.on('error', () => {}); socket.end(); });
  open.push(server);
  server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port));
});

const closedPort = async (): Promise<number> => {
  const port = await listening();
  const server = open.pop()!;
  await new Promise((done) => server.close(done));
  return port;
};

const ran = (command: string): Promise<string> => new Promise((done, failed) => {
  const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  child.on('error', failed);
  child.on('close', () => done(out));
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => new Promise((done) => server.close(done))));
});

describe('the port scan, run as the prober runs it', () => {
  it('says which ports answer, from which address, and why the others do not', async () => {
    const answers = await listening();
    const refuses = await closedPort();
    const scan = scanned(await ran(scanCommand('127.0.0.1', [answers, refuses])));
    expect(scan.map((each) => [each.port, each.answered])).toEqual([[answers, true], [refuses, false]]);
    expect(scan[0]!.said).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(scan[1]!.said).toBe('ECONNREFUSED');
  });
});

describe('connecting again to a port that answered', () => {
  it('says a port answers again and from where, and shows the connection while it is open', async () => {
    const answers = await listening();
    const said = await ran(againCommand('127.0.0.1', [answers]));
    expect(said).toMatch(new RegExp(`^${answers} answers again from 127\\.0\\.0\\.1:\\d+ to 127\\.0\\.0\\.1:${answers}$`, 'm'));
    expect(said).toContain(`== ${answers}: this connection, while open`);
  });

  it('says a port that no longer answers does not, with why', async () => {
    const refuses = await closedPort();
    expect(await ran(againCommand('127.0.0.1', [refuses]))).toBe(`${refuses} does not answer again: ECONNREFUSED\n`);
  });
});
