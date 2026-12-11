import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { describe, expect, it } from 'vitest';
import type { Reopening } from '@koala/engine-core/reopening';
import { linkToRoot } from './root-link.js';

const listening = (http: HttpServer, port = 0): Promise<number> =>
  new Promise((done) => http.listen(port, '127.0.0.1', () => done((http.address() as AddressInfo).port)));

const rootAt = () => {
  const http = createServer();
  const root = new Server(http);
  const tokens: unknown[] = [];
  root.of('/machine-account').use((socket, next) => {
    tokens.push(socket.handshake.auth.token);
    next(socket.handshake.auth.token ? undefined : new Error('Unauthorized: send a token of this machine\'s key'));
  });
  return { http, root, tokens };
};

const askedAgain = (heard: () => void = () => undefined) => {
  const asked: number[] = [];
  const again: Reopening = { get seconds() { return 0; }, take: () => 0, later: () => { throw new Error('asked again through after()'); }, after: async () => { asked.push(0); heard(); }, reset: () => undefined };
  return { again, asked };
};

describe('a machine whose root no longer knows it', () => {
  it('connects to root again no more, says why naming how to uninstall, and stops its service, uninstalling nothing', async () => {
    const { http, root, tokens } = rootAt();
    const port = await listening(http);
    const said: string[] = [];
    const happened: string[] = [];
    let stopped!: () => void;
    let connectsAgain!: (why: Error) => void;
    const ended = new Promise<void>((done, failed) => { stopped = done; connectsAgain = failed; });
    const { again, asked } = askedAgain(() => connectsAgain(new Error(`the machine connects to root again instead of stopping; it said: ${said.join(' | ')}`)));
    const link = linkToRoot({
      rootUrl: `http://127.0.0.1:${port}`,
      client: {
        token: async () => 'held',
        freshToken: async () => { throw Object.assign(new Error('server responded with an error in the response body'), { name: 'ResponseBodyError', status: 401, error: 'invalid_client' }); },
      },
      meshIp: async () => undefined,
      onKoala: () => undefined,
      onRemoved: () => { connectsAgain(new Error(`the machine uninstalled itself on root's refusal; it said: ${said.join(' | ')}`)); },
      onNotKnown: () => { happened.push('stopped its own service'); stopped(); },
      removeCommand: 'koala-agent remove',
      say: (line) => said.push(line),
      again,
    });
    try {
      await ended;
      expect(happened).toEqual(['stopped its own service']);
      expect(said).toContain('root no longer knows this machine (it refused: server responded with an error in the response body): it was removed at root, or its key was revoked, while the agent could not hear it. It connects to root again no more and stops its own service; it uninstalls nothing. To uninstall what the join put here, run: koala-agent remove');
      expect(asked).toEqual([]);
      expect(link.socket.active).toBe(false);
      expect(tokens).toEqual([undefined]);
    } finally {
      link.close();
      await root.close();
    }
  });
});

describe('a machine whose root cannot be reached', () => {
  it('keeps connecting until root is there, then connects with the token root gives it', async () => {
    const { http, root, tokens } = rootAt();
    const port = await listening(http);
    await new Promise<void>((done) => { http.close(() => done()); });
    const { again } = askedAgain();
    const said: string[] = [];
    const link = linkToRoot({
      rootUrl: `http://127.0.0.1:${port}`,
      client: { token: async () => 'held', freshToken: async () => 'fresh' },
      meshIp: async () => undefined,
      onKoala: () => undefined,
      onRemoved: () => { throw new Error('root never removed this machine'); },
      onNotKnown: () => { throw new Error('root still knows this machine'); },
      removeCommand: 'koala-agent remove',
      say: (line) => said.push(line),
      again,
    });
    try {
      await new Promise<void>((unreachable) => link.socket.once('connect_error', () => unreachable()));
      expect(link.socket.active).toBe(true);
      const connected = new Promise<void>((done) => link.socket.once('connect', () => done()));
      await listening(http, port);
      await connected;
      expect(tokens).toEqual(['fresh']);
      expect(said.some((line) => line.startsWith('root refused this machine for good'))).toBe(false);
    } finally {
      link.close();
      await root.close();
    }
  });

  it('connects again after a pause when root could not give it a token just now, and connects with the one it gives next', async () => {
    const { http, root, tokens } = rootAt();
    const port = await listening(http);
    const { again, asked } = askedAgain();
    let rootAnswers = false;
    const link = linkToRoot({
      rootUrl: `http://127.0.0.1:${port}`,
      client: {
        token: async () => 'held',
        freshToken: async () => {
          if (rootAnswers) return 'fresh';
          rootAnswers = true;
          throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
        },
      },
      meshIp: async () => undefined,
      onKoala: () => undefined,
      onRemoved: () => { throw new Error('root never removed this machine'); },
      onNotKnown: () => { throw new Error('root still knows this machine'); },
      removeCommand: 'koala-agent remove',
      say: () => undefined,
      again,
    });
    try {
      await new Promise<void>((done) => link.socket.once('connect', () => done()));
      expect(tokens).toEqual([undefined, 'fresh']);
      expect(asked).toEqual([0]);
    } finally {
      link.close();
      await root.close();
    }
  });
});
