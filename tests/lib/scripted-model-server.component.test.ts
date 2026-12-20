import { afterEach, describe, expect, it } from 'vitest';
import { callModel, ModelCallError, type EngineEndpoint } from '@koala/agent-engine';
import { PLATFORM_PERSONAS } from '../../apps/backend/src/extensions/platform/personas.js';
import { KEEPS_NOTHING } from './memory-keeper-turn.js';
import { serveScript, type ScriptedModelServer } from './scripted-model-server.js';

const SCRIPT = {
  rules: [
    { when: { asked: 'bring (\\w+) into git', notCalled: ['export_customizations'] }, reply: { think: 'I export it first.', call: [{ tool: 'export_customizations', arguments: { module: '{{asked.1}}' } }] } },
    { when: { called: ['export_customizations'] }, reply: { say: 'Exported: {{result.export_customizations}}' } },
  ],
};

const TOOLS = [{ type: 'function', function: { name: 'export_customizations', description: 'Export', parameters: { type: 'object', properties: {} } } }];

let server: ScriptedModelServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const endpointOf = (served: ScriptedModelServer, apiKey = served.key): EngineEndpoint => ({
  baseUrl: served.baseUrl, apiKey, model: 'scripted', rateLimitKey: `scripted-${apiKey}`, ownerId: 'owner', label: 'Scripted',
});

describe('a scripted model served from the test itself', () => {
  it('answers Koala\'s own model client with the script\'s thinking and tool call, then its words from the tool\'s result', async () => {
    server = await serveScript(SCRIPT, { listen: '127.0.0.1' });

    const first = await callModel({ endpoint: endpointOf(server), messages: [{ role: 'user', content: 'bring koala_adopt into git' }], tools: TOOLS, maxTokens: 512 });
    expect(first.thinking).toBe('I export it first.');
    expect(first.finishReason).toBe('tool_calls');
    expect(first.toolCalls.map((call) => [call.name, JSON.parse(call.arguments)])).toEqual([['export_customizations', { module: 'koala_adopt' }]]);

    const second = await callModel({
      endpoint: endpointOf(server),
      messages: [
        { role: 'user', content: 'bring koala_adopt into git' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'export_customizations', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '2 files' },
      ],
      tools: TOOLS,
      maxTokens: 512,
    });
    expect(second.content).toBe('Exported: 2 files');
    expect(server.answered()).toEqual([0, 1]);
  });

  it('refuses a caller without its key', async () => {
    server = await serveScript(SCRIPT, { listen: '127.0.0.1' });

    const refused = await callModel({ endpoint: endpointOf(server, 'wrong'), messages: [{ role: 'user', content: 'bring x into git' }], maxTokens: 64 }).catch((err: unknown) => err);

    expect(refused).toBeInstanceOf(ModelCallError);
    expect((refused as ModelCallError).status).toBe(401);
    expect(server.answered()).toEqual([]);
  });

  it('plays the memory keeper\'s turn as well as the script, keeping nothing', async () => {
    server = await serveScript(SCRIPT, { listen: '127.0.0.1' });
    const keeper = PLATFORM_PERSONAS.find((persona) => persona.slug === 'memory-keeper')!.prompt;

    const kept = await callModel({
      endpoint: endpointOf(server),
      messages: [{ role: 'system', content: keeper }, { role: 'user', content: 'A conversation with the person has reached a conclusion (it has gone quiet). person: bring koala_adopt into git' }],
      tools: [{ type: 'function', function: { name: 'save_memory', description: 'Save', parameters: { type: 'object', properties: {} } } }],
      maxTokens: 512,
    });

    expect(kept.toolCalls).toEqual([]);
    expect(kept.content).toBe(KEEPS_NOTHING);
    expect(server.keeperTurns()).toBe(1);
    expect(server.answered()).toEqual([]);
    expect(server.misses()).toEqual([]);
  });

  it('refuses a request the script has no answer for, and keeps what was asked for the suite to name', async () => {
    server = await serveScript(SCRIPT, { listen: '127.0.0.1' });

    const missed = await callModel({ endpoint: endpointOf(server), messages: [{ role: 'user', content: 'something else' }], maxTokens: 64 }).catch((err: unknown) => err);

    expect((missed as ModelCallError).status).toBe(422);
    expect(server.misses()).toEqual(['the script has no answer for a request offering no tools, asked "something else"']);
  });
});
