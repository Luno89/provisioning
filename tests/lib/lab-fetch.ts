import { readFileSync } from 'node:fs';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';

const LOOPBACK = '127.0.0.1';

export function labFetch(caFile: string): typeof fetch {
  const tls = buildConnector({ ca: readFileSync(caFile) });
  const dispatcher = new Agent({ connect: (options, done) => tls({ ...options, hostname: LOOPBACK, servername: options.hostname }, done) });
  return ((input: string | URL, init?: RequestInit) => undiciFetch(input, { ...(init as object), dispatcher })) as unknown as typeof fetch;
}
