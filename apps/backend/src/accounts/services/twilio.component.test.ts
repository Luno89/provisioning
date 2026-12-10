import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { dependencyFetch } from '@koala/engine-core/http';
import { failureOf } from '@koala/engine-core/failures';
import { reportingFetch, type DependencyId, type DependencyReporter } from '../../platform/index.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { AuthService } from './AuthService.js';

const twilio = { accountSid: 'AC123', authToken: 'token', phoneNumber: '+15550199' };
const texted: UserMetadata = { id: 'user-20', email: 'user-20@example.com', twoFactorEnabled: true, twoFactorPreferredMethod: 'sms', twoFactorPhone: '+15550100', emailVerified: true, createdAt: '' };

const servers: http.Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => new Promise((closed) => { server.closeAllConnections(); server.close(closed); }))); });

const standIn = async (answer: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<string> => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => answer(req, body, res));
  });
  servers.push(server);
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const reported = () => {
  const said: string[] = [];
  const reporter: DependencyReporter = {
    failed: (dependency: DependencyId, error: unknown) => { said.push(`${dependency} failed: ${failureOf(error).reason}`); return undefined; },
    answered: (dependency: DependencyId) => { said.push(`${dependency} answered`); },
  };
  return { said, fetch: reportingFetch(reporter, 'twilio', dependencyFetch) };
};

const sending = (api: string, fetch: typeof globalThis.fetch) =>
  new AuthService(memoryDatabase(), { codeKey: 'the-data-key-codes-are-kept-with', twilio, twilioApi: api, fetch }).send2FACode(texted, '123456');

describe('a sign-in code sent by SMS through Twilio, over the one HTTP client to a stand-in for Twilio', () => {
  it('posts the code signed in as the account, and Needs attention hears that Twilio answered', async () => {
    let seen: { path?: string | undefined; auth?: string | undefined; body: string } = { body: '' };
    const api = await standIn((req, body, res) => { seen = { path: req.url, auth: req.headers.authorization, body }; res.statusCode = 201; res.end('{}'); });
    const { said, fetch } = reported();
    await sending(api, fetch);
    expect(seen.path).toBe('/2010-04-01/Accounts/AC123/Messages.json');
    expect(seen.auth).toBe(`Basic ${Buffer.from('AC123:token').toString('base64')}`);
    expect(new URLSearchParams(seen.body).get('Body')).toBe('Your Koala sign-in code is: 123456');
    expect(said).toEqual(['twilio answered']);
  });

  it('fails as temporary when Twilio is busy, and Needs attention hears Twilio is down', async () => {
    const api = await standIn((_req, _body, res) => { res.writeHead(503, { 'retry-after': '20' }); res.end('down'); });
    const { said, fetch } = reported();
    const failed = await sending(api, fetch).then(() => undefined, (err: unknown) => err);
    expect(failureOf(failed)).toEqual({ kind: 'temporary', reason: 'it answered 503, asking to be asked again after 20' });
    expect(said).toEqual(['twilio failed: it answered 503, asking to be asked again after 20']);
  });

  it('fails for good when Twilio refuses the account, with what it said', async () => {
    const api = await standIn((_req, _body, res) => { res.statusCode = 401; res.end('bad credentials'); });
    const failed = await sending(api, reported().fetch).then(() => undefined, (err: unknown) => err);
    expect((failed as Error).message).toBe('Twilio API responded with status 401: bad credentials');
    expect(failureOf(failed)).toEqual({ kind: 'final', reason: 'it refused the request (401)' });
  });
});
