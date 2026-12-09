import { describe, expect, it } from 'vitest';
import { judgeLayer, judgeTests, prunedSlow } from './slow.js';

const unit = (name: string, seconds: number) => ({ name, tier: 'unit' as const, seconds });
const component = (name: string, seconds: number) => ({ name, tier: 'component' as const, seconds });

describe('which tests over budget fail', () => {
  it('fails a held test over its budget that is not on the slow list, and only prints one on it', () => {
    const judged = judgeTests([component('a.component.test.ts > one', 30), component('a.component.test.ts > two', 20), component('a.component.test.ts > fast', 1)], { 'a.component.test.ts > two': 1 }, ['a.component.test.ts']);
    expect(judged.failing).toEqual(['a.component.test.ts > one: 30 s, over the 10 s a component test may take']);
    expect(judged.known).toEqual(['a.component.test.ts > two: 20 s, over the 10 s a component test may take']);
  });

  it('fails a unit test over its budget', () => {
    const judged = judgeTests([unit('a.test.ts > one', 3)], {}, ['a.test.ts']);
    expect(judged.failing).toEqual(['a.test.ts > one: 3 s, over the 1 s a unit test may take']);
  });

  it('fails an integration test over its budget', () => {
    const judged = judgeTests([{ name: 'a.integration.test.ts > slow', tier: 'integration', seconds: 40 }], {}, ['a.integration.test.ts']);
    expect(judged.failing).toEqual(['a.integration.test.ts > slow: 40 s, over the 30 s an integration test may take']);
  });

  it('lists a key of a file that ran and was not over budget, never one of a file that did not run or a layer', () => {
    const slow = { 'a.test.ts > fixed': 1, 'b.test.ts > not run': 1, 'layer unit': 1 };
    expect(judgeTests([unit('a.test.ts > fixed', 0.2)], slow, ['a.test.ts']).stale).toEqual(['a.test.ts > fixed']);
  });
});

describe('which layers over budget fail', () => {
  it('fails a layer over its budget unless it is on the list', () => {
    expect(judgeLayer('component', 400, {}).failing).toContain('the component layer took');
    expect(judgeLayer('component', 400, { 'layer component': 1 }).failing).toBeUndefined();
    expect(judgeLayer('component', 400, { 'layer component': 1 }).known).toBeDefined();
  });

  it('fails the unit layer over its two minutes', () => {
    expect(judgeLayer('unit', 121, {}).failing).toBe('the unit layer took 2.0 min, over the 2.0 min it may take');
  });

  it('fails the integration layer over its budget', () => {
    expect(judgeLayer('integration', 901, {}).failing).toContain('the integration layer took');
  });

  it('lists a layer on the list that was within budget', () => {
    expect(judgeLayer('component', 20, { 'layer component': 1 })).toEqual({ stale: 'layer component' });
    expect(judgeLayer('component', 20, {})).toEqual({});
  });
});

describe('pruning the slow list', () => {
  it('drops the keys named and keeps the rest', () => {
    expect(prunedSlow({ a: 1, b: 1, 'layer unit': 1 }, ['a'])).toEqual({ b: 1, 'layer unit': 1 });
  });
});
