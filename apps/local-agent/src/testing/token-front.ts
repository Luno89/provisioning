import { readFile } from 'node:fs/promises';
import http2 from 'node:http2';
import { dirname, join } from 'node:path';
import type { TemporalWorld } from './temporal-world.js';

export interface TokenFront {
  address: string;
  polls(): string[];
  connections(): number;
  end(token: string): void;
  cut(): void;
  close(): Promise<void>;
}

const UNAUTHENTICATED = '16';

const withoutPseudo = (headers: http2.IncomingHttpHeaders, keep: string[] = []) =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !name.startsWith(':') || keep.includes(name)));

const tokenOf = (headers: http2.IncomingHttpHeaders): string => (headers.authorization ?? '').replace(/^Bearer\s+/i, '');

export async function tokenCheckingFront(world: TemporalWorld): Promise<TokenFront> {
  const tlsDir = dirname(world.certificates.caPath);
  const server = http2.createSecureServer({ cert: await readFile(join(tlsDir, 'server.crt'), 'utf8'), key: await readFile(join(tlsDir, 'server.key'), 'utf8') });
  const upstream = http2.connect(`http://${world.plain.address}`);
  const ended = new Set<string>();
  const polls: string[] = [];
  const sessions = new Set<http2.ServerHttp2Session>();
  let opened = 0;
  server.on('session', (session) => {
    opened += 1;
    sessions.add(session);
    session.once('close', () => sessions.delete(session));
  });
  server.on('stream', (stream, headers) => {
    const token = tokenOf(headers);
    if (String(headers[':path'] ?? '').endsWith('/PollActivityTaskQueue')) polls.push(token);
    if (ended.has(token)) {
      stream.respond({ ':status': 200, 'content-type': 'application/grpc', 'grpc-status': UNAUTHENTICATED, 'grpc-message': 'Unauthorized: the token ended' }, { endStream: true });
      return;
    }
    const up = upstream.request(withoutPseudo(headers, [':method', ':path']));
    let trailers: http2.OutgoingHttpHeaders = {};
    up.on('trailers', (said: http2.IncomingHttpHeaders) => { trailers = withoutPseudo(said); });
    up.on('response', (answered) => {
      if (stream.closed) return undefined;
      if (answered['grpc-status'] !== undefined) return stream.respond(withoutPseudo(answered, [':status']), { endStream: true });
      stream.respond(withoutPseudo(answered, [':status']), { waitForTrailers: true });
      stream.once('wantTrailers', () => stream.sendTrailers(trailers));
      up.pipe(stream);
      return undefined;
    });
    up.on('error', () => { if (!stream.closed) stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR); });
    stream.pipe(up);
    stream.on('close', () => { if (!up.closed) up.close(http2.constants.NGHTTP2_CANCEL); });
  });
  const address = await new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`127.0.0.1:${(server.address() as { port: number }).port}`)));
  return {
    address,
    polls: () => [...polls],
    connections: () => opened,
    end: (token) => { ended.add(token); },
    cut: () => { for (const session of sessions) session.destroy(); },
    close: async () => {
      for (const session of sessions) session.destroy();
      upstream.close();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
