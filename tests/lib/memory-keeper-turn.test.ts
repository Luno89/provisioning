import { describe, expect, it } from 'vitest';
import type { ScriptRequest } from '../../apps/backend/src/checks/index.js';
import { PLATFORM_PERSONAS } from '../../apps/backend/src/extensions/platform/personas.js';
import { KEEPS_NOTHING, keeperAnswer } from './memory-keeper-turn.js';

const keeperPrompt = PLATFORM_PERSONAS.find((persona) => persona.slug === 'memory-keeper')!.prompt;

const request = (system: string, tools: string[], content: string): ScriptRequest => ({
  tools,
  messages: [{ role: 'system', content: system }, { role: 'user', content }],
});

const CONCLUDED = 'A conversation with the person has reached a conclusion (it has gone quiet). Remember what in it will still matter in later conversations.\n\nperson: @koala what does the card form need';

describe('the memory keeper\'s turn, played for every script a live suite serves', () => {
  it('has the keeper, released onto the scripted default model, keep nothing and say so, whether or not what concluded was kept to a project', () => {
    for (const tools of [['search_memories', 'save_memory', 'read_run'], ['search_memories', 'save_memory', 'forget_memory', 'read_run', 'propose_practice']]) {
      expect(keeperAnswer(request(keeperPrompt, tools, CONCLUDED))).toEqual({ say: KEEPS_NOTHING, calls: [] });
    }
  });

  it('is no answer for anything else Koala asks, memory tools offered or not, so the script answers it or refuses it', () => {
    expect(keeperAnswer(request('You are Koala.', ['save_memory', 'forget_memory', 'search_memories'], CONCLUDED))).toBeUndefined();
    expect(keeperAnswer(request(keeperPrompt, [], CONCLUDED))).toBeUndefined();
  });
});
