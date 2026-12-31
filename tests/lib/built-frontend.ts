import { createReadStream, existsSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { succeeded } from '@koala/engine-core/processes';
import { here } from './processes.js';

const FRONTEND = fileURLToPath(new URL('../../apps/frontend/', import.meta.url));
const TYPES: Readonly<Record<string, string>> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json' };

export async function builtFrontend(into: string): Promise<void> {
  await succeeded(here, { command: 'npx', args: ['vite', 'build', '--outDir', into, '--logLevel', 'error'], cwd: FRONTEND, env: { NODE_ENV: 'production' } });
}

export const koalaServing = (built: string, answers: Readonly<Record<string, unknown>>): RequestListener => (request, response) => {
  const { pathname } = new URL(request.url!, 'http://koala.test');
  if (pathname.startsWith('/socket.io/')) return;
  if (pathname.startsWith('/api/')) {
    const answer = answers[pathname];
    response.statusCode = answer === undefined ? 501 : 200;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(answer ?? { error: `the test answers no ${request.method} ${pathname}` }));
    return;
  }
  const file = join(built, pathname === '/' ? 'index.html' : pathname);
  if (!existsSync(file)) {
    response.statusCode = 404;
    response.end();
    return;
  }
  response.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(response);
};
