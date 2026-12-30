import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { RequestError } from '@agentclientprotocol/sdk';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AcpSessionError, openAcpSession, probeAcp, requestErrorSaid, sessionErrorSaid } from './acp-session.js';
import type { AgentEvent } from './acp-events.js';
import type { Confined, Reach } from './confinement.js';
import { scriptedProgram } from './testing/scripted-agent.js';

const launch = { command: 'claude-code-acp', args: ['--stdio'], env: { CLAUDE_CONFIG_DIR: '/home/person/.claude' } };

describe('a coding agent waiting for the person to sign it in', () => {
  it('shows the link to open once, and when the run stops before its session opened, kills it and says so', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'acp-session-unit-'));
    const signedIn = path.join(dir, 'signed-in');
    const LINK = 'https://accounts.google.com/o/oauth2/v2/auth?state=1';
    const streams = recordingProcesses(() => ({ converses: scriptedProgram({ name: 'agy', version: '1', signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }], link: LINK, waitFor: signedIn }, turns: [] }) }));
    const stop = new AbortController();
    const events: AgentEvent[] = [];
    const onEvent = (event: AgentEvent) => {
      events.push(event);
      if (event.type === 'sign-in') stop.abort();
    };
    const opening = openAcpSession({ launch: { command: 'agy', args: [], signIn: 'oauth-personal' }, cwd: dir, confined: () => streams, signal: stop.signal, onEvent, onPermission: async () => ({ cancelled: true }) });
    await expect(opening).rejects.toThrow('agy was stopped before its session opened');
    expect(events).toEqual([{ type: 'sign-in', url: LINK }]);
    expect(streams.recorded.map((recorded) => recorded.stoppedWith)).toEqual(['SIGKILL']);
    await writeFile(signedIn, 'yes');
    await rm(dir, { recursive: true, force: true });
  });
});

describe('a coding agent that is signed in on the machine already', () => {
  const METHODS = [{ id: 'api-key', name: 'API Key' }, { id: 'chat-gpt', name: 'ChatGPT' }];
  const REFUSES = 'CODEX_API_KEY or OPENAI_API_KEY is not set';
  const codex = (saved: string | undefined, askable = true) => recordingProcesses(() => ({
    converses: scriptedProgram({ name: 'codex-acp', version: '2.7.0', signIn: { methods: METHODS, refuses: REFUSES, ...(saved ? { saved } : {}), ...(askable ? { saysStatus: true } : {}) }, models: { current: 'm', available: [{ id: 'm', name: 'M' }] }, turns: [] }),
  }));
  const codexWith = (signIn: string) => ({ command: 'codex-acp', args: [], signIn });

  it('opens with the key it saved when that is the way chosen, asking for no key again', async () => {
    const probed = await probeAcp(codexWith('api-key'), '/work', { confined: () => codex('api-key') });
    expect(probed.noSession).toBeUndefined();
    expect(probed.models?.current).toBe('m');
    const session = await openAcpSession({ launch: codexWith('api-key'), cwd: '/work', confined: () => codex('api-key'), onEvent: () => undefined, onPermission: async () => ({ cancelled: true }) });
    expect(session.sessionId).toBe('scripted-1');
    await session.close();
  });

  it('signs in the way chosen when it is signed in another way, or not at all, or does not say', async () => {
    const refused = `codex-acp could not sign in with api-key: ${REFUSES}`;
    for (const signedInAs of [codex('chat-gpt'), codex(undefined), codex('api-key', false)]) {
      expect((await probeAcp(codexWith('api-key'), '/work', { confined: () => signedInAs })).noSession).toBe(refused);
    }
  });
});

describe('the keys a person set for their coding agents', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(['CODEX_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'])('reach the agent as %s', async (name) => {
    vi.stubEnv(name, 'a-key');
    const streams = recordingProcesses(() => undefined);
    await expect(probeAcp(launch, '/work', { confined: () => streams })).rejects.toThrow('could not start');
    expect(streams.recorded[0]?.run.env).toMatchObject({ [name]: 'a-key' });
  });

  it('reach only the agent they are for, once Koala knows which it is', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'a-key');
    vi.stubEnv('OPENAI_API_KEY', 'another-key');
    const streams = recordingProcesses(() => undefined);
    await expect(probeAcp({ command: 'claude-agent-acp', args: [] }, '/work', { agent: 'claude', confined: () => streams })).rejects.toThrow('could not start');
    expect(streams.recorded[0]?.run.env).toMatchObject({ ANTHROPIC_API_KEY: 'a-key' });
    expect(streams.recorded[0]?.run.env).not.toHaveProperty('OPENAI_API_KEY');
  });
});

describe('what a coding agent is let reach', () => {
  it('is its session\'s folder and its own sign-in folder, when it is checked and when it works', async () => {
    const reaches: Reach[] = [];
    const confined: Confined = (reach) => {
      reaches.push(reach);
      return recordingProcesses(() => undefined);
    };
    const codex = { command: 'codex-acp', args: [], hides: ['~/clients'] };
    await expect(probeAcp(codex, '/work', { agent: 'codex', confined })).rejects.toThrow('could not start');
    await expect(openAcpSession({ launch: codex, agent: 'codex', cwd: '/work/shop', confined, onEvent: () => undefined, onPermission: async () => ({ cancelled: true }) })).rejects.toThrow('could not start');
    const keeps = [path.join(os.homedir(), '.codex')];
    const hides = ['~/clients'];
    expect(reaches).toEqual([{ workspace: '/work', keeps, hides }, { workspace: '/work/shop', keeps, hides }]);
  });

  it('is said when it cannot be given, and the agent is not started', async () => {
    const streams = recordingProcesses(() => undefined);
    const wide = { command: 'mine', args: [], signInFolder: '~' };
    await expect(probeAcp(wide, '/work', { agent: 'mine', confined: () => streams })).rejects.toThrow('~ cannot be the sign-in folder of mine');
    await expect(openAcpSession({ launch: wide, agent: 'mine', cwd: '/work', confined: () => streams, onEvent: () => undefined, onPermission: async () => ({ cancelled: true }) })).rejects.toThrow('~ cannot be the sign-in folder of mine');
    expect(streams.ran).toEqual([]);
  });
});

describe('a file a coding agent asks Koala to write', () => {
  it('is written inside its session\'s folder, and refused outside it with nothing written there', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'acp-session-unit-'));
    const cwd = path.join(dir, 'work');
    await mkdir(cwd);
    const streams = recordingProcesses(() => ({ converses: scriptedProgram({ name: 'scripted', version: '1', turns: [
      { steps: [{ write: { path: 'addons/shop.py', content: 'price = 3\n' } }] },
      { steps: [{ write: { path: '../escaped.txt', content: 'out' } }] },
    ] }) }));
    const session = await openAcpSession({ launch: { command: 'scripted', args: [] }, cwd, confined: () => streams, onEvent: () => undefined, onPermission: async () => ({ cancelled: true }) });
    await session.prompt('write it');
    expect(await readFile(path.join(cwd, 'addons/shop.py'), 'utf8')).toBe('price = 3\n');
    await expect(session.prompt('escape')).rejects.toThrow(/outside the session's folder/);
    expect(await readdir(dir)).toEqual(['work']);
    await rm(dir, { recursive: true, force: true });
  });
});

describe('a coding agent that is not on the machine', () => {
  it('is said to be missing when probed, and was asked for in the folder with its own environment', async () => {
    const streams = recordingProcesses(() => undefined);
    await expect(probeAcp(launch, '/work', { confined: () => streams })).rejects.toThrow('could not start claude-code-acp: spawn claude-code-acp ENOENT');
    expect(streams.recorded[0]?.run).toMatchObject({ command: 'claude-code-acp', args: ['--stdio'], cwd: '/work', env: { CLAUDE_CONFIG_DIR: '/home/person/.claude' } });
  });

  it('is said to be missing when a session is opened', async () => {
    const streams = recordingProcesses(() => undefined);
    await expect(openAcpSession({ launch, cwd: '/work', confined: () => streams, onEvent: () => undefined, onPermission: async () => ({ cancelled: true }) })).rejects.toThrow('could not start claude-code-acp');
  });

  it('is said to have exited when it ends before answering', async () => {
    const streams = recordingProcesses(() => ({ stderr: 'not signed in\n', code: 2 }));
    await expect(probeAcp(launch, '/work', { confined: () => streams })).rejects.toThrow('claude-code-acp exited (2) without answering as an ACP agent\nnot signed in');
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
