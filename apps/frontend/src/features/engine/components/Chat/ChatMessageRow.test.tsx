import { render, screen, within, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { unsavedNow } from '../../../platform';
import ChatMessageRow from './ChatMessageRow.js';

describe('ChatMessageRow — User and Assistant turn rendering', () => {
  it('renders user message with You label and content', () => {
    render(<ChatMessageRow message={{ role: 'user', content: 'What is the cluster status?' }} />);
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('What is the cluster status?')).toBeInTheDocument();
  });

  it('names who wrote a message someone else wrote, in place of You', () => {
    render(<ChatMessageRow message={{ role: 'user', content: 'Ship it on Friday', authorName: 'ann@example.com' }} />);
    expect(screen.getByText('ann@example.com')).toBeInTheDocument();
    expect(screen.queryByText('You')).toBeNull();
  });

  it('says that an answer is about builds the reader\'s role does not show, with no reaction to add and nothing else of it', () => {
    render(<ChatMessageRow packLabel="Koala" conversationId="channel-p1" changes={{ react: vi.fn(), edit: vi.fn(), remove: vi.fn() }} message={{ id: 'a1', role: 'assistant', content: '', hidden: 'builds', at: '2026-12-01T00:00:00.000Z' }} />);
    expect(screen.getByTestId('message-hidden')).toHaveTextContent('Koala answered about the project\'s builds, which your role does not show.');
    expect(screen.queryByText('[No textual response]')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders assistant message with thinking disclosure and markdown', () => {
    render(
      <ChatMessageRow
        packLabel="KOALA"
        message={{
          role: 'assistant',
          content: 'Here is the **status** of the fleet.',
          reasoning: 'Checking node readiness across k3d clusters.',
        }}
      />
    );

    expect(screen.getByText('KOALA')).toBeInTheDocument();
    expect(screen.getByText(/Thought Process & Analysis/i)).toBeInTheDocument();
    expect(screen.getByText('Checking node readiness across k3d clusters.')).toBeInTheDocument();
    expect(screen.getByText('status')).toBeInTheDocument();
  });

  it('extracts <think> tags from content and puts them into the thinking disclosure', () => {
    render(
      <ChatMessageRow
        packLabel="KOALA"
        message={{
          role: 'assistant',
          content: '<think>Inspecting namespace system pods.</think>All pods are healthy.',
        }}
      />
    );

    expect(screen.getByText(/Thought Process & Analysis/i)).toBeInTheDocument();
    expect(screen.getByText('Inspecting namespace system pods.')).toBeInTheDocument();
    expect(screen.getByText('All pods are healthy.')).toBeInTheDocument();
  });

  it('renders tool calls with tool name, status, and expandable details', () => {
    render(
      <ChatMessageRow
        packLabel="Assistant"
        message={{
          role: 'assistant',
          content: 'I executed the diagnostics command.',
          toolCalls: [
            { id: 'tool-1', name: 'kubectl_get_pods', args: '{"namespace":"default"}', ok: true, digest: 'Found 3 pods' },
            { id: 'tool-2', name: 'read_logs', args: '{"pod":"backend-1"}', ok: false, digest: 'Pod not ready' },
          ],
        }}
      />
    );

    expect(screen.getByText('kubectl_get_pods')).toBeInTheDocument();
    expect(screen.getByText('read_logs')).toBeInTheDocument();
    expect(screen.getByText('1 failed')).toBeInTheDocument();
    expect(screen.queryByText('completed')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('read_logs'));
    const every = screen.getByLabelText('Every read_logs call');
    expect(within(every).getByText('failed')).toBeInTheDocument();
    fireEvent.click(within(every).getByText('read_logs'));
    expect(screen.getByText('Pod not ready')).toBeInTheDocument();
  });

  it('counts a turn\'s calls by tool and shows the step it is on now, even when that tool is already counted', () => {
    render(
      <ChatMessageRow
        isStreaming
        message={{
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 's1', name: 'search_web', args: '{"q":"a"}', ok: true, digest: 'one' },
            { id: 'f1', name: 'fetch_web_page', args: '{"url":"x"}', ok: true, digest: 'two' },
            { id: 's2', name: 'search_web', args: '{"q":"b"}', ok: true, digest: 'three' },
            { id: 's3', name: 'search_web', args: '{"q":"c"}', running: true },
          ],
        }}
      />
    );

    const used = screen.getByLabelText('Tools used');
    expect(within(used).getByText('×3')).toBeInTheDocument();
    expect(within(used).getByText('×1')).toBeInTheDocument();
    const now = screen.getByLabelText('Working on now');
    expect(within(now).getByText('search_web')).toBeInTheDocument();
    expect(within(now).getByText(/running/i)).toBeInTheDocument();
    expect(screen.queryByText('one')).not.toBeInTheDocument();
  });

  it('folds calls that made files into the counts and gathers the files behind one toggle', () => {
    const onOpenDocument = vi.fn();
    render(
      <ChatMessageRow
        onOpenDocument={onOpenDocument}
        message={{
          role: 'assistant',
          content: 'Saved the sources.',
          toolCalls: [
            { id: 'w1', name: 'write_file', ok: true, digest: 'ok', artifacts: [{ kind: 'file', workspace: 'ws', path: 'sources/a.md' }] },
            { id: 'w2', name: 'write_file', ok: true, digest: 'ok', artifacts: [{ kind: 'file', workspace: 'ws', path: 'sources/b.md' }] },
          ],
        }}
      />
    );

    expect(screen.getByText('×2')).toBeInTheDocument();
    expect(screen.queryByText('sources/a.md')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('2 things made'));
    fireEvent.click(screen.getByText('sources/b.md'));
    expect(onOpenDocument).toHaveBeenCalledWith({ kind: 'file', workspace: 'ws', path: 'sources/b.md' });
  });

  it('shows only the counts once the turn has ended', () => {
    render(
      <ChatMessageRow
        message={{
          role: 'assistant',
          content: 'Done.',
          toolCalls: [
            { id: 's1', name: 'search_web', ok: true, digest: 'one' },
            { id: 's2', name: 'search_web', ok: true, digest: 'two' },
          ],
        }}
      />
    );

    expect(screen.getByText('×2')).toBeInTheDocument();
    expect(screen.queryByLabelText('Working on now')).not.toBeInTheDocument();
  });

  it('renders active thinking state while streaming', () => {
    render(
      <ChatMessageRow
        packLabel="Assistant"
        isStreaming={true}
        message={{
          role: 'assistant',
          content: '',
          reasoning: 'Deciding next step...',
        }}
      />
    );

    expect(screen.getByText(/Thinking & Analyzing\.\.\./i)).toBeInTheDocument();
    expect(screen.getByText('Deciding next step...')).toBeInTheDocument();
  });
});

describe('reactions on a message', () => {
  const theirs = { id: 'm1', role: 'user' as const, content: 'Ship it on Friday', authorName: 'ann@example.com' };
  const changes = () => ({ react: vi.fn(), edit: vi.fn(), remove: vi.fn() });

  it('shows each emoji with its count under the message, the reader\'s own marked, and who added it', () => {
    render(<ChatMessageRow changes={changes()} message={{ ...theirs, reactions: [{ emoji: '👍', count: 3, mine: true, names: ['bo@example.com', 'cy@example.com'] }, { emoji: '🎉', count: 1, mine: false, names: ['bo@example.com'] }] }} />);
    const shown = within(screen.getByTestId('message-reactions'));
    const thumb = shown.getByRole('button', { name: '👍 3' });
    expect(thumb).toHaveAttribute('aria-pressed', 'true');
    expect(thumb).toHaveAttribute('title', 'You, bo@example.com and cy@example.com reacted with 👍');
    const party = shown.getByRole('button', { name: '🎉 1' });
    expect(party).toHaveAttribute('aria-pressed', 'false');
    expect(party).toHaveAttribute('title', 'bo@example.com reacted with 🎉');
  });

  it('takes the reader\'s own reaction away when they press it, and adds theirs to one they have not given', () => {
    const made = changes();
    render(<ChatMessageRow changes={made} message={{ ...theirs, reactions: [{ emoji: '👍', count: 2, mine: true, names: ['bo@example.com'] }, { emoji: '🎉', count: 1, mine: false, names: ['bo@example.com'] }] }} />);
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));
    fireEvent.click(screen.getByRole('button', { name: '🎉 1' }));
    expect(made.react.mock.calls).toEqual([['m1', '👍', false], ['m1', '🎉', true]]);
  });

  it('opens a picker to add a reaction, on a person\'s message and on Koala\'s, and closes it once one is picked', () => {
    const made = changes();
    render(<ChatMessageRow changes={made} message={{ id: 'm2', role: 'assistant', content: 'Done.' }} />);
    expect(screen.queryByRole('group', { name: 'Pick a reaction' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a reaction' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Pick a reaction' })).getByRole('button', { name: '👍' }));
    expect(made.react).toHaveBeenCalledWith('m2', '👍', true);
    expect(screen.queryByRole('group', { name: 'Pick a reaction' })).toBeNull();
  });

  it('shows the reactions as they are, with nothing to press, to someone who may not write in the room', () => {
    render(<ChatMessageRow message={{ ...theirs, reactions: [{ emoji: '👍', count: 2, mine: false, names: ['bo@example.com', 'cy@example.com'] }] }} />);
    expect(within(screen.getByTestId('message-reactions')).getByText('👍 2')).toHaveAttribute('title', 'bo@example.com and cy@example.com reacted with 👍');
    expect(screen.queryByRole('button', { name: '👍 2' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a reaction' })).toBeNull();
  });

  it('offers no reaction on a message that is not kept yet, or while Koala is still writing it', () => {
    const { unmount } = render(<ChatMessageRow changes={changes()} message={{ role: 'user', content: 'on its way' }} />);
    expect(screen.queryByRole('button', { name: 'Add a reaction' })).toBeNull();
    unmount();
    render(<ChatMessageRow changes={changes()} isStreaming message={{ id: 'm3', role: 'assistant', content: 'Wri' }} />);
    expect(screen.queryByRole('button', { name: 'Add a reaction' })).toBeNull();
  });
});

describe('changing or deleting one\'s own message', () => {
  const mine = { id: 'm1', role: 'user' as const, content: 'Ship it on Friday' };
  const changes = () => ({ react: vi.fn(), edit: vi.fn(), remove: vi.fn() });

  it('lets its author change the words in place, and keeps the old words when they cancel', () => {
    const made = changes();
    render(<ChatMessageRow changes={made} own message={mine} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    const box = screen.getByRole('textbox', { name: 'Your message' });
    expect(box).toHaveValue('Ship it on Friday');
    fireEvent.change(box, { target: { value: 'Ship it on Monday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(made.edit).not.toHaveBeenCalled();
    expect(screen.getByText('Ship it on Friday')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your message' }), { target: { value: ' Ship it on Monday ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(made.edit).toHaveBeenCalledWith('m1', 'Ship it on Monday');
    expect(screen.queryByRole('textbox', { name: 'Your message' })).toBeNull();
  });

  it('is named among what signing out would lose while its words are changed and not saved, and only then', () => {
    render(<ChatMessageRow changes={changes()} own message={mine} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    expect(unsavedNow()).toEqual([]);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your message' }), { target: { value: 'Ship it on Monday' } });
    expect(unsavedNow()).toEqual(['a message you sent']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(unsavedNow()).toEqual([]);
  });

  it('saves nothing when the words are the same, and cannot save a message with no words and no file', () => {
    const made = changes();
    render(<ChatMessageRow changes={made} own message={mine} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(made.edit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit message' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your message' }), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('asks before deleting, deletes on yes and keeps the message on Keep', () => {
    const made = changes();
    render(<ChatMessageRow changes={made} own message={mine} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete message' }));
    expect(screen.getByText('Delete this message for everyone here? It cannot be brought back.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(made.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete message' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(made.remove).toHaveBeenCalledWith('m1');
  });

  it('offers neither on another person\'s message, on Koala\'s, or to someone who may not write', () => {
    const { rerender } = render(<ChatMessageRow changes={changes()} message={{ ...mine, authorName: 'ann@example.com' }} />);
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete message' })).toBeNull();
    rerender(<ChatMessageRow changes={changes()} message={{ id: 'm2', role: 'assistant', content: 'Done.' }} />);
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull();
    rerender(<ChatMessageRow own message={mine} />);
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete message' })).toBeNull();
  });

  it('marks a changed message as edited, with when', () => {
    render(<ChatMessageRow message={{ ...mine, editedAt: '2026-12-01T10:00:00.000Z' }} />);
    expect(screen.getByTestId('message-edited')).toHaveTextContent('edited');
    expect(screen.getByTestId('message-edited')).toHaveAttribute('title', `Edited ${new Date('2026-12-01T10:00:00.000Z').toLocaleString()}`);
  });

  it('leaves a deleted message as a line that says so, with who wrote it and nothing to do to it', () => {
    render(<ChatMessageRow changes={changes()} own address="channel" onAskKoala={vi.fn()} message={{ ...mine, content: '', deletedAt: '2026-12-01T10:00:00.000Z' }} />);
    expect(screen.getByTestId('message-deleted')).toHaveTextContent('This message was deleted.');
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.queryByText('[No textual response]')).toBeNull();
    expect(screen.queryByTestId('message-address')).toBeNull();
    for (const name of ['Edit message', 'Delete message', 'Add a reaction', 'Ask Koala']) expect(screen.queryByRole('button', { name })).toBeNull();
  });
});
