import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { temporalDial } from '@koala/engine-core/temporal-dial';
import { WORKFLOWS } from './work-places.js';

const STARTS_WORK_ON: Record<'root' | 'instance', readonly string[]> = {
  root: ['koala-backend', 'koala-worker-host'],
  instance: ['koala-backend', 'koala-worker-engine', 'koala-worker-cluster', 'koala-worker-host'],
};

function apiKeyOf(auth: unknown): string {
  const key = (auth as { apiKey?: unknown }).apiKey;
  if (typeof key !== 'function') throw new Error('the dial carries no signed grant of its own');
  return (key as () => string)();
}

function claimsOf(token: string): { sub?: string; permissions?: string[]; exp?: number } {
  const [, body] = token.split('.');
  return JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8')) as { sub?: string; permissions?: string[]; exp?: number };
}

describe('the Temporal grant each process signs for itself', () => {
  const folder = mkdtempSync(join(tmpdir(), 'koala-grants-'));
  const caPath = join(folder, 'ca.crt');
  writeFileSync(caPath, 'a CA');
  const settings = (namespace: string) => ({ temporal: { address: 'temporal:7233', namespace, caPath }, keys: { temporal: 'a-temporal-signing-secret' } });

  it('lets every process of a role that starts work write to the namespace its client starts that work in, which Temporal\'s default authorizer needs to start, signal and cancel', () => {
    const wrong: string[] = [];
    for (const role of ['root', 'instance'] as const) {
      const starts = Object.entries(WORKFLOWS).filter(([, started]) => started.roles.includes(role)).map(([name]) => name);
      if (!starts.length) continue;
      for (const subject of STARTS_WORK_ON[role]) {
        const claims = claimsOf(apiKeyOf(temporalDial(subject, settings(`koala-${role}`)).auth));
        if (claims.sub !== subject) wrong.push(`${subject} signs as ${claims.sub}`);
        if (!claims.permissions?.includes(`koala-${role}:write`)) wrong.push(`${subject} on ${role}, which starts ${starts.join(', ')}, is granted ${claims.permissions?.join(', ') ?? 'nothing'}, not koala-${role}:write`);
        if (!claims.exp || claims.exp * 1000 <= Date.now()) wrong.push(`${subject}'s grant has already ended`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
