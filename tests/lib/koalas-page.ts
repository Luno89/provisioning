import { readFileSync } from 'node:fs';
import type { RequestListener, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { policyText } from '../../apps/backend/src/platform/lib/csp.js';
import { ROOT } from '../coupling/artifacts.js';

const FRONTEND = join(ROOT, 'apps/frontend');
const TYPES: Record<string, string> = { js: 'text/javascript', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json' };

const send = (response: ServerResponse, type: string, body: string | Buffer): void => {
  response.writeHead(200, { 'content-type': type, 'content-security-policy': policyText() }).end(body);
};

export const script = (response: ServerResponse, body: string): void => send(response, 'text/javascript', body);

export const koalasPage = (app: RequestListener): RequestListener => (request, response) => {
  const path = request.url!;
  if (path === '/') return send(response, 'text/html', readFileSync(join(FRONTEND, 'index.html')));
  if (path.startsWith('/src/')) return app(request, response);
  return send(response, TYPES[path.split('.').at(-1)!]!, readFileSync(join(FRONTEND, 'public', path)));
};
