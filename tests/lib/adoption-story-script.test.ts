import { describe, expect, it } from 'vitest';
import { answerFrom, type ScriptMessage, type ScriptRequest } from '../../apps/backend/src/checks/index.js';
import { adoptionStoryScript } from './adoption-story-script.js';

const MODULE = 'odoo_release_check_x_customizations';
const REFS = ['edited-view/id:186', 'field/koala.probe.x_koala_note'];
const LEAF = 'plan-1-b0-l0';
const script = adoptionStoryScript({ module: MODULE, refs: REFS });
const NO_CONTEXT = { tasks: [], leaves: [], world: {} };

const EXECUTOR_TOOLS = ['run_command', 'read_file', 'write_file', 'list_dir', 'mark_waiting', 'export_customizations'];
const JUDGE_TOOLS = ['read_file', 'list_dir', 'run_command', 'settle_leaf', 'read_run'];
const TASK = `Work the task Export 2 customizations into ${MODULE} and check they install.\n\nitem:\n{"description": "Call export_customizations with refs ${JSON.stringify(REFS).replace(/"/g, '\\"')}. Then run odoo-check on ${MODULE} and commit addons/${MODULE}."}`;
const CLAIM = `item:\n{\n  "leafId": "${LEAF}",\n  "leafBody": "addons/${MODULE} holds what was made or changed in the live app"\n}`;

const asked = (tools: string[], content: string, ...turns: [string, Record<string, unknown>, string][]): ScriptRequest => ({
  tools,
  messages: [
    { role: 'system', content: 'You carry out one unit of work. Available: bash, git, odoo-check.' },
    { role: 'user', content },
    ...turns.flatMap(([tool, args, result], index): ScriptMessage[] => [
      { role: 'assistant', content: '', tool_calls: [{ id: `c${index}`, function: { name: tool, arguments: JSON.stringify(args) } }] },
      { role: 'tool', tool_call_id: `c${index}`, content: result },
    ]),
  ],
});

const answer = (request: ScriptRequest) => {
  const outcome = answerFrom(script, request, NO_CONTEXT);
  if ('miss' in outcome) throw new Error(outcome.miss);
  return outcome.answer;
};

const EXPORTED = `Wrote addons/${MODULE}, exact copies of the live app's records (do not edit them):\n- addons/${MODULE}/__manifest__.py`;
const COMMITTED = `odoo-check: PASSED\n[leaf/${LEAF} 1a285e2] Bring what was made in the live app into git\n create mode 100644 addons/${MODULE}/__manifest__.py`;

describe('the adoption story played by a script, as Koala asks it', () => {
  it('has the executor export the refs it was given', () => {
    expect(answer(asked(EXECUTOR_TOOLS, TASK)).calls).toEqual([{ name: 'export_customizations', arguments: { refs: REFS } }]);
  });

  it('has the executor check the module with odoo-check and commit it only when it passed', () => {
    const [call] = answer(asked(EXECUTOR_TOOLS, TASK, ['export_customizations', { refs: REFS }, EXPORTED])).calls;
    expect(call?.name).toBe('run_command');
    expect(call?.arguments.command).toContain(`odoo-check ${MODULE} addons`);
    expect(call?.arguments.command).toContain('*"odoo-check: PASSED"*) git add');
  });

  it('has the executor say what it did once the commit is made', () => {
    const said = answer(asked(EXECUTOR_TOOLS, TASK, ['export_customizations', { refs: REFS }, EXPORTED], ['run_command', { command: 'check' }, COMMITTED]));
    expect(said.calls).toEqual([]);
    expect(said.say).toContain(`odoo-check ${MODULE} addons passed`);
  });

  it('has no answer when the check failed, so the suite names that request', () => {
    const outcome = answerFrom(script, asked(EXECUTOR_TOOLS, TASK, ['export_customizations', { refs: REFS }, EXPORTED], ['run_command', { command: 'check' }, 'odoo-check: FAILED']), NO_CONTEXT);
    expect(outcome).toHaveProperty('miss');
  });

  it('has the judge check the module itself, then settle the leaf it was handed as verified, then say so', () => {
    const [check] = answer(asked(JUDGE_TOOLS, CLAIM)).calls;
    expect(check?.name).toBe('run_command');
    expect(check?.arguments.command).toContain(`odoo-check ${MODULE} addons`);

    const [settle] = answer(asked(JUDGE_TOOLS, CLAIM, ['run_command', { command: 'check' }, 'odoo-check verified by the judge'])).calls;
    expect(settle).toMatchObject({ name: 'settle_leaf', arguments: { leafId: LEAF, verdict: 'verified' } });

    const said = answer(asked(JUDGE_TOOLS, CLAIM, ['run_command', { command: 'check' }, 'odoo-check verified by the judge'], ['settle_leaf', { leafId: LEAF }, `settled ${LEAF} — verified`]));
    expect(said.calls).toEqual([]);
    expect(said.say).toContain('verified');
  });

  it('has the judge settle nothing when its own check failed', () => {
    expect(answerFrom(script, asked(JUDGE_TOOLS, CLAIM, ['run_command', { command: 'check' }, 'odoo-check: FAILED']), NO_CONTEXT)).toHaveProperty('miss');
  });

  it('has the memory keeper, which runs on the same default model as the story goes, keep nothing and say so', () => {
    const said = answer(asked(['search_memories', 'save_memory', 'forget_memory', 'read_run'], 'A conversation with the person has reached a conclusion (something was decided in it). Remember what in it will still matter in later conversations.'));
    expect(said.calls).toEqual([]);
    expect(said.say).toBe('Nothing here needs remembering beyond what the project already holds.');
  });

  it('has the task\'s judge check the module itself, record the work as met, then say so', () => {
    const tools = ['read_file', 'list_dir', 'run_command', 'record_verdict'];
    const work = `work: I exported 2 customizations into addons/${MODULE}.\n\nexpected: addons/${MODULE} holds the exported files unchanged and odoo-check passes on it`;
    const [check] = answer(asked(tools, work)).calls;
    expect(check?.arguments.command).toContain(`odoo-check ${MODULE} addons`);

    const [verdict] = answer(asked(tools, work, ['run_command', { command: 'check' }, 'odoo-check verified by the judge'])).calls;
    expect(verdict).toMatchObject({ name: 'record_verdict', arguments: { verdict: 'met', judged: [`addons/${MODULE}`] } });

    const said = answer(asked(tools, work, ['run_command', { command: 'check' }, 'odoo-check verified by the judge'], ['record_verdict', { verdict: 'met' }, 'recorded: met']));
    expect(said.calls).toEqual([]);
    expect(said.say).toContain('met');

    expect(answerFrom(script, asked(tools, work, ['run_command', { command: 'check' }, 'odoo-check: FAILED']), NO_CONTEXT)).toHaveProperty('miss');
  });

  it('has the question whether the task\'s verdict says the work is met, asked of the judge\'s outputs as Koala hands them over, answered yes only for the judge\'s met', () => {
    const question = (text: string): ScriptRequest => ({ tools: [], messages: [{ role: 'system', content: 'You answer one yes-or-no question.' }, { role: 'user', content: `Question: Does this verdict say the work meets what was expected? Answer no if it is unproven or only partly done.\n\nText:\n${JSON.stringify({ result: text }, null, 2)}` }] });
    expect(answer(question(`The work is met: odoo-check ${MODULE} addons passed.`)).say).toMatch(/^yes\n/);
    expect(answerFrom(script, question('The work is not met: odoo-check failed.'), NO_CONTEXT)).toHaveProperty('miss');
  });
});
