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
