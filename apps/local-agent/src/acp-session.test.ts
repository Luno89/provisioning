import { describe, expect, it } from 'vitest';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { RequestError } from '@agentclientprotocol/sdk';
import { AcpSessionError, openAcpSession, probeAcp, requestErrorSaid, sessionErrorSaid } from './acp-session.js';

const launch = { command: 'claude-code-acp', args: ['--stdio'], env: { CLAUDE_CONFIG_DIR: '/home/person/.claude' } };

describe('a coding agent that is not on the machine', () => {
  it('is said to be missing when probed, and was asked for in the folder with its own environment', async () => {
    const streams = recordingProcesses(() => undefined);
    await expect(probeAcp(launch, '/work', streams)).rejects.toThrow('could not start claude-code-acp: spawn claude-code-acp ENOENT');
    expect(streams.recorded[0]?.run).toMatchObject({ command: 'claude-code-acp', args: ['--stdio'], cwd: '/work', env: { CLAUDE_CONFIG_DIR: '/home/person/.claude' } });
  });

  it('is said to be missing when a session is opened', async () => {
    const streams = recordingProcesses(() => undefined);
    await expect(openAcpSession({ launch, cwd: '/work', streams, onEvent: () => undefined, onPermission: async () => ({ cancelled: true }) })).rejects.toThrow('could not start claude-code-acp');
  });

  it('is said to have exited when it ends before answering', async () => {
    const streams = recordingProcesses(() => ({ stderr: 'not signed in\n', code: 2 }));
    await expect(probeAcp(launch, '/work', streams)).rejects.toThrow('claude-code-acp exited (2) without answering as an ACP agent\nnot signed in');
  });
});

describe('what an agent said when it refused a request', () => {
  it('is the agent\'s own reason in place of "Internal error", and the protocol\'s words beside the reason otherwise', () => {
    expect(requestErrorSaid(RequestError.internalError({ details: 'Not logged in' }))).toBe('Not logged in');
    expect(requestErrorSaid(RequestError.internalError({ message: 'quota used up' }))).toBe('quota used up');
    expect(requestErrorSaid(RequestError.internalError({ status: 529 }))).toBe('{"status":529}');
    expect(requestErrorSaid(RequestError.authRequired('sign in with /login'))).toBe('Authentication required: sign in with /login');
    expect(requestErrorSaid(RequestError.internalError({}))).toBe('Internal error');
  });

  it('uses the agent\'s own data or stderr when a session fails to open', () => {
    expect(sessionErrorSaid(RequestError.internalError('Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER'), [])).toBe('Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER');
    expect(sessionErrorSaid(RequestError.internalError('Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER'), ['startup info'])).toBe('Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER');
    expect(sessionErrorSaid(RequestError.internalError({ details: 'no longer supported for individuals' }), [])).toBe('no longer supported for individuals');
    expect(sessionErrorSaid(RequestError.internalError(), ['provider not configured'])).toBe('provider not configured');
    expect(sessionErrorSaid(RequestError.internalError(), [])).toBe('Internal error');
    expect(sessionErrorSaid(new AcpSessionError('gemini exited (1) before opening a session', 'no longer supported for individuals'), [])).toBe('no longer supported for individuals');
    expect(sessionErrorSaid(new AcpSessionError('gemini exited (1) before opening a session', ''), [])).toBe('gemini exited (1) before opening a session');
    expect(sessionErrorSaid(new Error('Connection closed'), ['no longer supported for individuals'])).toBe('no longer supported for individuals');
    expect(sessionErrorSaid(new Error('Connection closed'), [])).toBe('Connection closed');
  });
});
