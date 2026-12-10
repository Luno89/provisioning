import { describe, expect, it } from 'vitest';
import type { EnvironmentDriver, ExecRequest, ExecResult } from '@koala/engine-core';
import { failureOf } from '@koala/engine-core/failures';
import { execFetch } from './workspace-servers.js';

const driver = (result: ExecResult) => {
  const ran: string[] = [];
  const exec = async (request: ExecRequest): Promise<ExecResult> => { ran.push(request.command); return result; };
  return { ran, driver: { exec } as unknown as EnvironmentDriver };
};

describe('a call to a server in the workspace, made with curl there', () => {
  it('limits only the connecting, never how long the server takes to answer', async () => {
    const world = driver({ exitCode: 0, stdout: 'HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\n\r\nfine', stderr: '' });
    const answer = await execFetch(world.driver)('http://127.0.0.1:4100/mcp', { method: 'POST', body: '{}' });
    expect(await answer.text()).toBe('fine');
    expect(world.ran[0]).toContain('--connect-timeout 10');
    expect(world.ran[0]).not.toContain('--max-time');
  });

  it('fails with what curl met, so a refused connection is asked again and a name that does not resolve is final', async () => {
    const refused = await execFetch(driver({ exitCode: 7, stdout: '', stderr: 'curl: (7) Failed to connect' }).driver)('http://127.0.0.1:4100/mcp').then(() => undefined, (err: unknown) => err);
    expect(failureOf(refused)).toEqual({ kind: 'temporary', reason: 'it refused the connection (ECONNREFUSED)' });
    const unknown = await execFetch(driver({ exitCode: 6, stdout: '', stderr: 'curl: (6) Could not resolve host' }).driver)('http://nowhere/mcp').then(() => undefined, (err: unknown) => err);
    expect(failureOf(unknown)).toEqual({ kind: 'final', reason: 'its name does not resolve (ENOTFOUND)' });
  });
});
