import { render, screen, within, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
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
