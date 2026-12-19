import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { RequestError, type AgentSideConnection } from '@agentclientprotocol/sdk';
import { processHost, scriptedAgent, serveScript, type ScriptHost } from './acp-script-agent.js';

const connection = {} as AgentSideConnection;
const host: ScriptHost = { printErr: () => undefined, exit: () => new Promise<never>(() => undefined) };

describe('the scripted ACP agent', () => {
  it('opens a session with its configured models when no session error is scripted', () => {
    const agent = scriptedAgent({
      name: 'scripted',
      version: '1.0.0',
      models: { current: 'flash', available: [{ id: 'flash', name: 'Flash' }] },
      turns: [],
    }, connection, host);
    const created = agent.newSession({ cwd: '/work', mcpServers: [] }) as { sessionId: string; configOptions?: unknown[] };
    expect(created.sessionId).toBe('scripted-1');
    expect(created.configOptions).toHaveLength(1);
  });

  it('offers its sign-in methods and opens no session until it is signed in with one of them', async () => {
    const agent = scriptedAgent({
      name: 'agy',
      version: '1.5.0',
      signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }] },
      turns: [],
    }, connection, host);
    const init = await agent.initialize({ protocolVersion: 1 });
    expect(init.authMethods).toEqual([{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }]);
    expect(() => agent.newSession({ cwd: '/work', mcpServers: [] })).toThrow(/Authentication required/);
    await expect(Promise.resolve().then(() => agent.authenticate({ methodId: 'vertex' }))).rejects.toThrow(/vertex/);
    expect(() => agent.newSession({ cwd: '/work', mcpServers: [] })).toThrow(/Authentication required/);
    await agent.authenticate({ methodId: 'oauth-personal' });
    expect((agent.newSession({ cwd: '/work', mcpServers: [] }) as { sessionId: string }).sessionId).toBe('scripted-1');
  });

  it('signs in through a link only once the file the person\'s sign-in makes appears, and at once when it is already there', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'acp-script-sign-in-'));
    const done = path.join(folder, 'signed-in');
    const agent = scriptedAgent({ name: 'agy', version: '1.5.0', signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }], waitFor: done }, turns: [] }, connection, host);
    let signedIn = false;
    const signing = Promise.resolve(agent.authenticate({ methodId: 'oauth-personal' })).then(() => { signedIn = true; });
    await new Promise((settle) => setImmediate(settle));
    expect(signedIn).toBe(false);
    expect(() => agent.newSession({ cwd: '/work', mcpServers: [] })).toThrow(/Authentication required/);
    writeFileSync(done, 'yes');
    await signing;
    expect((agent.newSession({ cwd: '/work', mcpServers: [] }) as { sessionId: string }).sessionId).toBe('scripted-1');

    const again = scriptedAgent({ name: 'agy', version: '1.5.0', signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }], waitFor: done }, turns: [] }, connection, host);
    await again.authenticate({ methodId: 'oauth-personal' });
    expect((again.newSession({ cwd: '/work', mcpServers: [] }) as { sessionId: string }).sessionId).toBe('scripted-1');
  });

  it('loads a session it was asked for again, replaying its history and keeping the model picked in it', async () => {
    const updates: unknown[] = [];
    const told = { sessionUpdate: async (update: unknown) => { updates.push(update); } } as unknown as AgentSideConnection;
    const models = { current: 'flash', available: [{ id: 'flash', name: 'Flash' }, { id: 'pro', name: 'Pro' }] };
    const agent = scriptedAgent({ name: 'scripted', version: '1.0.0', models, turns: [] }, told, host);
    const { sessionId } = agent.newSession({ cwd: '/work', mcpServers: [] }) as { sessionId: string };
    await agent.setSessionConfigOption!({ sessionId, configId: 'model', value: 'pro' });

    const loaded = await agent.loadSession!({ sessionId, cwd: '/work', mcpServers: [{ type: 'http', name: 'koala', url: 'http://koala.test/mcp', headers: [] }] });
    expect(loaded).toEqual({ configOptions: [expect.objectContaining({ id: 'model', currentValue: 'pro' })] });
    expect(updates).toEqual([{ sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed history' } } }]);

    const unknown = await agent.loadSession!({ sessionId: 'from-before', cwd: '/work', mcpServers: [] });
    expect(unknown).toEqual({ configOptions: [expect.objectContaining({ id: 'model', currentValue: 'flash' })] });
  });

  it('loads no session before it is signed in', async () => {
    const agent = scriptedAgent({ name: 'agy', version: '1.5.0', signIn: { methods: [{ id: 'oauth-personal', name: 'Log in with Google' }] }, turns: [] }, connection, host);
    await expect(Promise.resolve().then(() => agent.loadSession!({ sessionId: 'scripted-1', cwd: '/work', mcpServers: [] }))).rejects.toThrow(/Authentication required/);
  });

  it('refuses newSession with the scripted JSON-RPC error when noSession is set', () => {
    const agent = scriptedAgent({
      name: 'goose',
      version: '1.59.2',
      noSession: { code: -32603, message: 'Internal error', data: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER' },
      turns: [],
    }, connection, host);
    let thrown: unknown;
    try {
      void agent.newSession({ cwd: '/work', mcpServers: [] });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(RequestError);
    expect(thrown).toMatchObject({
      code: -32603,
      message: 'Internal error',
      data: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER',
    });
  });
});

describe('the scripted ACP agent as a program', () => {
  it('answers ACP on its standard streams as the agent its script names', async () => {
    const scriptPath = path.join(mkdtempSync(path.join(tmpdir(), 'acp-script-')), 'script.json');
    writeFileSync(scriptPath, JSON.stringify({ name: 'agy', version: '1.5.0', turns: [] }));
    const input = new PassThrough();
    const output = new PassThrough();
    const answered = new Promise<string>((resolve) => { output.once('data', (chunk: Buffer) => resolve(chunk.toString('utf8'))); });

    serveScript(scriptPath, { input, output }, host);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })}\n`);

    expect(JSON.parse(await answered)).toMatchObject({ id: 1, result: { agentInfo: { name: 'agy', version: '1.5.0' } } });
  });

  it('refuses to start without a script, saying how it is run', () => {
    expect(() => serveScript(undefined, { input: new PassThrough(), output: new PassThrough() }, host)).toThrow('usage: acp-script-agent <script.json>');
  });

  it('ends its own process with the code a script\'s exit step names', async () => {
    const exited = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    try {
      await processHost.exit(7);
      expect(exited).toHaveBeenCalledWith(7);
    } finally {
      exited.mockRestore();
    }
  });
});
