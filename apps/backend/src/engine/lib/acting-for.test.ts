import { describe, expect, it } from 'vitest';
import { askedByCollaborator, heldBackFromOthers, keptToProblem } from './acting-for.js';

describe('a run a collaborator asked for', () => {
  it('is one whose principal is not the owner of the data it works on', () => {
    expect(askedByCollaborator({ id: 'cy' }, 'ann')).toBe(true);
    expect(askedByCollaborator({ id: 'ann' }, 'ann')).toBe(false);
  });
});

describe('what the memory keeper does with a conversation others talked in', () => {
  it('keeps only project memories, replaces and forgets nothing, and proposes nothing', () => {
    expect(keptToProblem('save_memory', { title: 'x', text: 'y' })).toBeUndefined();
    expect(keptToProblem('save_memory', { title: 'x', text: 'y', scope: 'project' })).toBeUndefined();
    expect(keptToProblem('save_memory', { title: 'x', text: 'y', scope: 'global' })).toMatch(/never global/);
    expect(keptToProblem('save_memory', { title: 'x', text: 'y', replaces: 'm1' })).toMatch(/replaces nothing/);
    for (const tool of ['forget_memory', 'propose_practice', 'propose_prompt_change', 'propose_scenario', 'propose_tool_note', 'request_procedure_change']) {
      expect(keptToProblem(tool, {}), tool).toMatch(/people other than the owner/);
      expect(heldBackFromOthers(tool)).toBe(true);
    }
    expect(keptToProblem('search_memories', { query: 'x' })).toBeUndefined();
    expect(heldBackFromOthers('search_memories')).toBe(false);
  });
});
