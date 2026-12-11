import { describe, expect, it } from 'vitest';
import { matches, mock } from 'vitest-mock-extended';
import { succeeded, type ProcessRun, type Processes } from '@koala/engine-core/processes';
import type { WorkflowRun, Workflows } from '../lib/workflows.js';

describe('the mocks a unit test stands in for real dependencies with', () => {
  it('answers a program by the arguments it was given, and only those', async () => {
    const processes = mock<Processes>();
    processes.run.calledWith(matches<ProcessRun>((run) => run.command === 'git' && run.args.join(' ') === 'branch --show-current')).mockResolvedValue({ code: 0, stdout: 'main\n', stderr: '' });
    expect(await succeeded(processes, { command: 'git', args: ['branch', '--show-current'] })).toBe('main\n');
    expect(await processes.run({ command: 'git', args: ['branch', '-D', 'main'] })).toBeUndefined();
    expect(processes.run).toHaveBeenCalledTimes(2);
  });

  it('stands in for Temporal with the client\'s own types', async () => {
    const workflows = mock<Workflows>();
    const run = mock<WorkflowRun>();
    workflows.getHandle.calledWith('run-1').mockReturnValue(run);
    run.query.mockResolvedValue({ cancelled: true });
    expect(await workflows.getHandle('run-1').query('runState')).toEqual({ cancelled: true });
    expect(workflows.getHandle('run-2')).toBeUndefined();
  });
});
