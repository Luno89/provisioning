import { describe, expect, it } from 'vitest';
import { storyRunEnded } from './run-ended.js';

describe('a tree\'s run that closed before its story ended', () => {
  it('says the run\'s own outcome and reason beside Temporal\'s status, which says only that the workflow returned', () => {
    expect(storyRunEnded({ temporal: 'COMPLETED', result: { outcome: 'failed', reason: 'No models available' } }))
      .toBe('the tree\'s run ended failed: No models available (its workflow completed), with the story still unfinished');
  });

  it('says when the run gave no reason', () => {
    expect(storyRunEnded({ temporal: 'COMPLETED', result: { outcome: 'interrupted' } }))
      .toBe('the tree\'s run ended interrupted, giving no reason (its workflow completed), with the story still unfinished');
  });

  it('says why the run gave no result when its workflow failed', () => {
    expect(storyRunEnded({ temporal: 'TERMINATED', error: 'Workflow execution terminated' }))
      .toBe('the tree\'s run gave no result: Workflow execution terminated (its workflow terminated), with the story still unfinished');
  });
});
