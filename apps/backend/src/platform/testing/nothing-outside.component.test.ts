import { once } from 'node:events';
import { createServer, get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import './nothing-outside.js';

const server = createServer((_req, res) => { res.end('here'); });
let port = 0;

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.close(); });

describe('a Koala started where nothing outside answers', () => {
  it.each(['https://api.nowhere.invalid/time', 'http://nowhere.invalid/'])('is refused at %s at once, as by a host that is there and does not listen', async (url) => {
    const failure = await fetch(url).catch((err: Error) => err);
    expect((failure as Error).cause).toMatchObject({ code: 'ECONNREFUSED', message: expect.stringContaining('this test reaches nothing outside this computer') as string });
  });

  it('is refused on any port and any way of asking, an address included', async () => {
    for (const opened of [() => connect(25, 'mx.nowhere.invalid'), () => connect({ port: 25, host: '192.88.99.1' })]) {
      const [failure] = await once(opened(), 'error') as [NodeJS.ErrnoException];
      expect(failure.code).toBe('ECONNREFUSED');
    }
  });

  it('is refused when Node\'s own http and https ask, which name no pipe by a null path', async () => {
    for (const asked of [() => httpGet('http://192.88.99.1/'), () => httpsGet('https://nowhere.invalid/')]) {
      const [failure] = await once(asked(), 'error') as [NodeJS.ErrnoException];
      expect(failure).toMatchObject({ code: 'ECONNREFUSED', message: expect.stringContaining('this test reaches nothing outside this computer') as string });
    }
  });

  it('still reaches what runs on this computer, by its address and as localhost', async () => {
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('here');
    expect(await (await fetch(`http://localhost:${port}`)).text()).toBe('here');
  });
});
