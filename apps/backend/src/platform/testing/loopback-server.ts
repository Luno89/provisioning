import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach } from 'vitest';

const closed = (server: http.Server): Promise<unknown> => new Promise((done) => { server.closeAllConnections(); server.close(done); });

export function loopbackServers(): { serve: (listener: http.RequestListener) => Promise<string>; stop: (url: string) => Promise<void> } {
  const servers = new Map<string, http.Server>();
  afterEach(async () => {
    const open = [...servers.values()];
    servers.clear();
    await Promise.all(open.map(closed));
  });
  return {
    serve: async (listener) => {
      const server = http.createServer(listener);
      await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      servers.set(url, server);
      return url;
    },
    stop: async (url) => {
      const server = servers.get(new URL(url).origin);
      if (!server) throw new Error(`no loopback server is serving ${url}`);
      servers.delete(new URL(url).origin);
      await closed(server);
    },
  };
}
