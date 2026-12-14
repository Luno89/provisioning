import { describe, expect, it } from 'vitest';
import { standingWorkflowsSaid } from './standing-workflows.js';

describe('the workflows root keeps standing, as an update asks for them', () => {
  it('names each workflow root starts again itself whenever it comes back, one to a line, and nothing a person waits on', () => {
    expect(standingWorkflowsSaid().split('\n')).toEqual(['dependency-watch', 'stored-files-sweep']);
  });
});
