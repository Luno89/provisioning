import { describe, it, expect } from 'vitest';
import { EXPECTATIONS, SCENARIO_FIELDS, SCRIPT_LOOKUPS, SCRIPT_REPLY, SCRIPT_WHEN, STAGE_ACTIONS, STEP_FIELDS, WORLD_FIELDS, renderCheckGuide } from './check-guide.js';

const ALL = { SCENARIO_FIELDS, WORLD_FIELDS, EXPECTATIONS, STAGE_ACTIONS, STEP_FIELDS, SCRIPT_WHEN, SCRIPT_REPLY, SCRIPT_LOOKUPS };

describe('the guide a check writer works from', () => {
  it('gives only examples that read as JSON, since they will be copied', () => {
    for (const [table, entries] of Object.entries(ALL)) {
      for (const [key, entry] of Object.entries(entries)) {
        if (entry.example === undefined) continue;
        expect(() => JSON.parse(entry.example!) as unknown, `${table}.${key}: ${entry.example}`).not.toThrow();
      }
    }
  });

  it('says where the person does what a stage action does, in the places the menu has: a workspace is edited in the project\'s Settings', () => {
    const guide = renderCheckGuide();
    expect(STAGE_ACTIONS.editWorkspace.means).toContain('as the person does in the project\'s Settings, under Workspace');
    for (const gone of ['the Studio', 'Infrastructure']) expect(guide).not.toContain(gone);
  });

  it('explains every part of a check, every expectation, stage action, script rule and lookup', () => {
    const guide = renderCheckGuide();
    for (const entries of Object.values(ALL)) {
      for (const key of Object.keys(entries)) expect(guide).toContain(`\`${key}\``);
    }
  });
});
