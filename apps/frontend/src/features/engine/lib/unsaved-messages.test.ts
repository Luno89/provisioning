import { describe, expect, it } from 'vitest';
import { unsavedMessages } from './unsaved-messages';

describe('the messages a chat shows that its conversation has not saved yet', () => {
  const sent = { id: 'm-1', role: 'user' as const, content: 'howdy' };
  const answer = { role: 'assistant' as const, content: 'Hi there', runId: 'run-1' };

  it('keeps what is not saved yet', () => {
    expect(unsavedMessages([], [sent, answer])).toEqual([sent, answer]);
  });

  it('drops a sent message once one with its id is saved, and an answer once its run\'s answer is', () => {
    expect(unsavedMessages([{ ...sent, runId: 'run-1' }], [sent, answer])).toEqual([answer]);
    expect(unsavedMessages([{ ...sent, runId: 'run-1' }, { ...answer, content: 'Hi there, saved' }], [sent, answer])).toEqual([]);
  });

  it('never takes the person\'s own message of a run for its answer', () => {
    expect(unsavedMessages([{ role: 'user', content: 'howdy', runId: 'run-1' }], [answer])).toEqual([answer]);
  });
});
