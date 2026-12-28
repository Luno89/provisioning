import { describe, expect, it } from 'vitest';
import { navidromeBehaviour } from '../testing/navidrome-behaviour.js';
import { navidromeInMemory } from '../testing/navidrome-in-memory.js';
import type { AppHttp } from './app-apis.js';
import { navidromeApi } from './navidrome-api.js';

const ANN = { sub: 'ann', email: 'ann@example.com' };
const nothingKept = async (): Promise<void> => undefined;

navidromeBehaviour(async () => navidromeInMemory());

describe('Navidrome answering something else than Koala asked for', () => {
  const answering = (answers: Record<string, () => Response>): AppHttp => async (path, init = {}) => {
    const answer = answers[`${init.method ?? 'GET'} ${path}`];
    if (!answer) throw new Error(`nothing answers ${init.method ?? 'GET'} ${path}`);
    return answer();
  };

  it('is shown as Navidrome\'s own answer, never as a wrong password', async () => {
    const http = answering({ 'POST /auth/login': () => new Response('Too Many Requests', { status: 429 }) });
    await expect(navidromeApi.handOver(http, 'admin-pw', ANN, 'user', nothingKept)).rejects.toThrow('Navidrome refused to sign koala in: 429 Too Many Requests');
  });

  it('is never read as set up when the administrator could not be made', async () => {
    const http = answering({ 'POST /auth/createAdmin': () => new Response('database is locked', { status: 500 }) });
    await expect(navidromeApi.takeOver(http, {}, nothingKept)).rejects.toThrow('Navidrome refused to make Koala its administrator: 500 database is locked');
  });

  it('is never handed to a browser when a part of the session is missing', async () => {
    const http = answering({ 'POST /auth/login': () => Response.json({ id: 'k', username: 'koala', name: 'koala', isAdmin: true, token: 't', subsonicSalt: 's' }) });
    await expect(navidromeApi.handOver(http, 'admin-pw', ANN, 'user', nothingKept)).rejects.toThrow('Navidrome signed koala in without its subsonicToken, so Koala cannot hand the session on');
  });

  it('is not asked for an account when this Koala no longer knows the person\'s email', async () => {
    await expect(navidromeApi.handOver(answering({}), 'admin-pw', { sub: 'ann' }, 'user', nothingKept)).rejects.toThrow('this Koala no longer knows the email of ann');
  });
});
