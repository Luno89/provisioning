import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { finished } from 'node:stream/promises';
import { ignore } from '@koala/engine-core/failures';
import { CLI_REDIRECT_HOST, CLI_REDIRECT_PATH } from '@koala/engine-core/root-client';

export interface CameBack {
  url: URL;
  answer(status: number, said: string): Promise<void>;
}

export interface Loopback {
  port: number;
  cameBack(state: string): Promise<CameBack>;
  close(): Promise<void>;
}

const answered = async (res: ServerResponse, status: number, said: string): Promise<void> => {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
  res.end(said);
  await finished(res).catch(ignore('a browser that went away before it was answered is told nothing; the terminal says how the sign-in ended'));
};

export async function loopback(): Promise<Loopback> {
  const server = createServer();
  await new Promise<void>((listening, refused) => {
    server.once('error', refused);
    server.listen(0, new URL(CLI_REDIRECT_HOST).hostname, listening);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    cameBack: (state) => new Promise((back) => {
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', `${CLI_REDIRECT_HOST}:${port}`);
        if (url.pathname !== CLI_REDIRECT_PATH || req.method !== 'GET') return void answered(res, 404, 'There is nothing here.');
        if (url.searchParams.get('state') !== state) return void answered(res, 400, 'This is not the sign-in your terminal is waiting for. Open the address it shows.');
        return back({ url, answer: (status, said) => answered(res, status, said) });
      });
    }),
    close: () => new Promise((closed) => {
      server.close(() => closed());
      server.closeAllConnections();
    }),
  };
}
