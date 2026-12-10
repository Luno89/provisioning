import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { failureOf } from '@koala/engine-core/failures';
import { nodeProcesses } from '../../platform/index.js';
import { pythonReach, reportedError, reportedIn } from './python-reach.js';

const LIMIT_MS = 300;

const ASKED = `
import socket, sys
url, how = sys.argv[1], sys.argv[2]
if how == 'lag':
    report(socket.gaierror(socket.EAI_AGAIN, 'Temporary failure in name resolution'), url)
    sys.exit(1)
if how == 'unknown':
    report(socket.gaierror(socket.EAI_NONAME, 'Name or service not known'), url)
    sys.exit(1)
held = []
if how == 'full':
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen(0)
    url = 'http://127.0.0.1:%d/' % listener.getsockname()[1]
    for _ in range(8):
        waiting = socket.socket()
        waiting.setblocking(False)
        waiting.connect_ex(listener.getsockname())
        held.append(waiting)
try:
    with opener.open(url) as answer:
        print('answered %d %s' % (answer.status, answer.read().decode()), flush=True)
except Exception as err:
    report(err, url)
    sys.exit(1)
`;

const asked = async (url: string, how = 'ask') => {
  const ran = await nodeProcesses.run({ command: 'python3', args: ['-c', pythonReach(LIMIT_MS) + ASKED, url, how] });
  return { ...ran, reported: reportedIn(ran.stdout) };
};

const judged = (reported: ReturnType<typeof reportedIn>) => failureOf(reportedError(reported!));

const servers: http.Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((closed) => { server.closeAllConnections(); server.close(closed); }))); });

const serving = async (answer: (res: http.ServerResponse) => void): Promise<string> => {
  const server = http.createServer((_req, res) => answer(res));
  servers.push(server);
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
};

describe('a Python program in a pod asks over HTTP with a limit on connecting, none on the answer, and reports what failed for the one rule', () => {
  it('reports a refused connection, which the rule asks again', async () => {
    const url = await serving((res) => res.end());
    await new Promise((closed) => { servers.pop()!.close(closed); });
    const ran = await asked(url);
    expect(ran.reported).toMatchObject({ url, code: 'ECONNREFUSED' });
    expect(judged(ran.reported)).toEqual({ kind: 'temporary', reason: 'it refused the connection (ECONNREFUSED)' });
  });

  it('reports a name that could not be looked up just now as lag the rule asks again, and one that does not exist as final', async () => {
    expect(judged((await asked('http://hf.example/', 'lag')).reported)).toEqual({ kind: 'temporary', reason: 'its name could not be looked up just now (EAI_AGAIN)' });
    expect(judged((await asked('http://hf.example/', 'unknown')).reported)).toEqual({ kind: 'final', reason: 'its name does not resolve (ENOTFOUND)' });
  });

  it('stops connecting at its limit when nothing takes the connection, which the rule asks again', async () => {
    const ran = await asked('', 'full');
    expect(ran.reported).toMatchObject({ code: 'ETIMEDOUT' });
    expect(judged(ran.reported).kind).toBe('temporary');
  });

  it('reports a 404 and a refused token as final, with the status', async () => {
    const gone = await serving((res) => { res.statusCode = 404; res.end('no such model'); });
    expect(judged((await asked(gone)).reported)).toEqual({ kind: 'final', reason: 'it says what was asked for is gone (404)' });
    const refused = await serving((res) => { res.statusCode = 401; res.end('gated'); });
    expect((await asked(refused)).reported).toMatchObject({ url: refused, status: 401 });
    expect(judged((await asked(refused)).reported)).toEqual({ kind: 'final', reason: 'it refused the request (401)' });
  });

  it('carries a busy answer\'s Retry-After, which the rule asks again', async () => {
    const busy = await serving((res) => { res.statusCode = 503; res.setHeader('Retry-After', '30'); res.end(); });
    expect(judged((await asked(busy)).reported)).toEqual({ kind: 'temporary', reason: 'it answered 503, asking to be asked again after 30' });
  });

  it('never cuts off an answer slower than the connect limit', async () => {
    const slow = await serving((res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.write('slow ');
        setTimeout(() => res.end('answer'), LIMIT_MS * 3);
      }, LIMIT_MS * 3);
    });
    const ran = await asked(slow);
    expect(ran.reported).toBeUndefined();
    expect(ran.stdout).toContain('answered 200 slow answer');
  });
});
