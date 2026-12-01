import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { freshPlaces } from './fresh-places.js';
import { onLoopback } from './loopback.js';
import { labFetch } from './lab-fetch.js';
import { fetchSide } from './handoff.js';

const NAME = 'app.koala.internal';

const certificate = (dir: string, name: string): { key: string; cert: string } => {
  const key = join(dir, `${name}.key`);
  const cert = join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', `/CN=${NAME}`, '-addext', `subjectAltName=DNS:${NAME}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key, cert };
};

describe('a lab name over https from this computer', () => {
  const folder = freshPlaces('lab-fetch-');
  const servers: Server[] = [];
  afterEach(() => { for (const server of servers.splice(0)) server.close(); });

  const labServer = async (dir: string): Promise<number> => {
    const { key, cert } = certificate(dir, 'lab');
    const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
      response.setHeader('set-cookie', ['__Host-koala_sid=abc; Path=/; Secure', 'other=1']);
      response.setHeader('location', '/#signed-in');
      response.setHeader('x-koala-edge', 'lab');
      response.statusCode = 302;
      response.end(`${request.method} ${request.headers.host} ${request.headers.cookie ?? ''}`);
    });
    servers.push(server);
    return onLoopback(server);
  };

  it('reaches the lab name on this computer, trusting the lab CA, and hands back the redirect, its headers and every cookie unfollowed', async () => {
    const dir = folder();
    const port = await labServer(dir);
    const hop = await fetchSide(`https://${NAME}:${port}`, 'a=1', labFetch(join(dir, 'lab.crt')))('/api/auth/me', { method: 'POST', cookie: 'b=2' });
    expect(hop).toMatchObject({ status: 302, location: '/#signed-in', setCookies: ['__Host-koala_sid=abc; Path=/; Secure', 'other=1'], body: `POST ${NAME}:${port} a=1; b=2` });
    expect(hop.headers?.['x-koala-edge']).toBe('lab');
  });

  it('refuses the lab name when its certificate is not from the CA it was told to trust', async () => {
    const dir = folder();
    const port = await labServer(dir);
    certificate(dir, 'stranger');
    await expect(fetchSide(`https://${NAME}:${port}`, undefined, labFetch(join(dir, 'stranger.crt')))('/')).rejects.toMatchObject({ cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
  });
});
