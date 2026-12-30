import { describe, expect, it } from 'vitest';
import { askedFrom, askedName, askedPlan } from './asked-work.js';
import { nextLeafStep } from './grove-leaf.js';
import { parsePlan } from './plan-proposals.js';

const paper = { id: 'research-paper', label: 'Research paper', doneMeans: 'Every claim carries a source.' };

describe('what someone asks Koala for without a project', () => {
  it('takes the question and its kind, and says what is wrong rather than cutting anything short', () => {
    expect(askedFrom({ question: '  Which queue should we use? ', type: 'research-paper', version: '2' })).toEqual({ question: 'Which queue should we use?', type: 'research-paper', version: '2' });
    expect(askedFrom({ question: 'Which queue?', type: 'research-paper' })).toEqual({ question: 'Which queue?', type: 'research-paper' });
    expect(askedFrom({ question: '  ', type: 'research-paper' })).toEqual({ problem: 'Say what you want to know, or have made.' });
    expect(askedFrom({ type: 'research-paper' })).toEqual({ problem: 'Say what you want to know, or have made.' });
    expect(askedFrom({ question: 'Which queue?' })).toEqual({ problem: 'Pick what kind of work it is.' });
    expect(askedFrom({ question: 'x'.repeat(2001), type: 'research-paper' })).toEqual({ problem: 'What you ask has at most 2000 characters; this has 2001.' });
  });

  it('is listed by its first line, cut between words when that is long', () => {
    expect(askedName('Which queue?\nWe have three.')).toBe('Which queue?');
    expect(askedName('one two  three')).toBe('one two three');
    const long = askedName(`${'word '.repeat(40)}end`);
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long).toMatch(/word…$/);
    expect(askedName('x'.repeat(200))).toBe(`${'x'.repeat(80)}…`);
  });
});

describe('the plan of work asked for without a project', () => {
  const world = { treeTypes: [], existingLeafIds: new Set<string>() };

  it('is one story holding the whole question as its one task, so a run has it to work and never sends it to the planner', () => {
    const plan = askedPlan({ treeId: 't1', question: 'Which queue?\nWe have three.', type: paper });
    expect(plan.treeId).toBe('t1');
    expect(plan.branches.map((branch) => [branch.title, branch.leaves.map((leaf) => [leaf.title, leaf.body])])).toEqual([['Research paper', [['Which queue?', 'Which queue?\nWe have three.']]]]);
    expect(plan.branches[0]!.leaves[0]!.tasks).toMatchObject([{ title: 'Which queue?', description: 'Which queue?\nWe have three.', doneMeans: 'Every claim carries a source.', dependsOn: [] }]);
    const tasks = plan.branches[0]!.leaves[0]!.tasks.map((task) => ({ id: task.key, title: task.title, status: 'accepted' as const, dependsOn: task.dependsOn, runs: [] }));
    expect(nextLeafStep(tasks)).toEqual({ kind: 'run', taskIds: ['answer'] });
  });

  it('is a plan Koala itself could have proposed', () => {
    const plan = askedPlan({ treeId: 't1', question: 'Which queue?', type: paper });
    expect(parsePlan(plan as unknown as Record<string, unknown>, world)).toEqual({ plan });
  });
});
