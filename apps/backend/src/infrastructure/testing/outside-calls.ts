import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface OutsideCalls {
  readonly asked: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  stop(): Promise<void>;
}

export async function refusingOutsideCalls(): Promise<OutsideCalls> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(new URL(request.url ?? '', 'http://no-host').host);
    response.writeHead(502, { connection: 'close' }).end();
  });
  server.on('connect', (request, socket) => {
    asked.push(request.url ?? '');
    socket.on('error', () => socket.destroy());
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); });
  const proxy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    asked,
    env: {
      HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', NODE_OPTIONS: '--use-env-proxy',
    },
    stop: () => new Promise((stopped, failed) => { server.close((err) => { if (err) failed(err); else stopped(); }); }),
  };
}
