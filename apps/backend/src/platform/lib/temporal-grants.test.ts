import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startingDial, TEMPORAL_CLIENT_SUBJECT } from './temporal-client.js';

function grantOf(auth: unknown): { sub?: string; permissions?: string[]; exp?: number } {
  const key = (auth as { apiKey?: unknown }).apiKey;
  if (typeof key !== 'function') throw new Error('the dial carries no signed grant of its own');
  const [, body] = (key as () => string)().split('.');
  return JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8')) as { sub?: string; permissions?: string[]; exp?: number };
}

describe('the Temporal grant of the client that starts every workflow Koala starts', () => {
  it('lets it write to the namespace it starts work in, which Temporal\'s default authorizer needs to start, signal and cancel', () => {
    const folder = mkdtempSync(join(tmpdir(), 'koala-grants-'));
    const caPath = join(folder, 'ca.crt');
    writeFileSync(caPath, 'a CA');
    const given = { temporal: { address: 'temporal:7233', namespace: 'koala-instance', caPath }, keys: { temporal: 'a-temporal-signing-secret' } };
    const grant = grantOf(startingDial(given).auth);
    expect(grant.sub).toBe(TEMPORAL_CLIENT_SUBJECT);
    expect(grant.permissions).toEqual([`${given.temporal.namespace}:write`]);
    expect((grant.exp ?? 0) * 1000).toBeGreaterThan(Date.now());
  });
});
