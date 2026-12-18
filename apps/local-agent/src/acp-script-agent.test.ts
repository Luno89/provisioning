import { describe, expect, it } from 'vitest';
import { RequestError, type AgentSideConnection } from '@agentclientprotocol/sdk';
import { scriptedAgent } from './acp-script-agent.js';

const connection = {} as AgentSideConnection;

describe('the scripted ACP agent', () => {
  it('opens a session with its configured models when no session error is scripted', () => {
    const agent = scriptedAgent({
      name: 'scripted',
      version: '1.0.0',
      models: { current: 'flash', available: [{ id: 'flash', name: 'Flash' }] },
      turns: [],
    }, connection);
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
    }, connection);
    const init = await agent.initialize({ protocolVersion: 1 });
    expect(init.authMethods).toEqual([{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }]);
    expect(() => agent.newSession({ cwd: '/work', mcpServers: [] })).toThrow(/Authentication required/);
    await expect(Promise.resolve().then(() => agent.authenticate({ methodId: 'vertex' }))).rejects.toThrow(/vertex/);
    expect(() => agent.newSession({ cwd: '/work', mcpServers: [] })).toThrow(/Authentication required/);
    await agent.authenticate({ methodId: 'oauth-personal' });
    expect((agent.newSession({ cwd: '/work', mcpServers: [] }) as { sessionId: string }).sessionId).toBe('scripted-1');
  });

  it('refuses newSession with the scripted JSON-RPC error when noSession is set', () => {
    const agent = scriptedAgent({
      name: 'goose',
      version: '1.59.2',
      noSession: { code: -32603, message: 'Internal error', data: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER' },
      turns: [],
    }, connection);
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
