import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi } from 'vitest';
import type * as filesApi from '../../../files/api/files';
import { listOwnGifs } from '../../../files/api/files';
import { unsavedNow } from '../../../platform';
import ChatComposer from './ChatComposer.js';

vi.mock('../../../files/api/files', async (orig) => ({ ...(await orig<typeof filesApi>()), listOwnGifs: vi.fn() }));

const mockPack = { id: 'koala', name: 'Koala', label: 'KOALA', desc: 'General Builder' };

const base = {
  onSend: vi.fn(),
  onStop: vi.fn(),
  isStreaming: false,
  activePack: mockPack,
  onOpenPersonaDrawer: vi.fn(),
};

describe('ChatComposer — Modern floating capsule input', () => {
  it('says in a line who answers and on which model, with the way to change it, in place of the model chip when asked to', () => {
    const onOpenModelDrawer = vi.fn();
    render(<ChatComposer {...base} modelLabel="Qwen3 27B (study-pc)" onOpenModelDrawer={onOpenModelDrawer} answering />);
    expect(screen.getByText(/^Answering:/)).toHaveTextContent('Answering: Koala · on Qwen3 27B (study-pc) change');
    expect(screen.queryByTitle('Which model answers in this conversation')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change the model that answers' }));
    expect(onOpenModelDrawer).toHaveBeenCalledTimes(1);
  });

  it('shows the model as a chip, and no such line, when not asked for it', () => {
    render(<ChatComposer {...base} modelLabel="Qwen3 27B (study-pc)" onOpenModelDrawer={vi.fn()} />);
    expect(screen.getByTitle('Which model answers in this conversation')).toHaveTextContent('Qwen3 27B (study-pc)');
    expect(screen.queryByText(/^Answering:/)).toBeNull();
  });

  it('says its person is typing while the box holds words and the cursor, and not once it is empty, sent or left', () => {
    const typed: boolean[] = [];
    render(<ChatComposer {...base} onTyping={(typing) => { typed.push(typing); }} />);
    const box = screen.getByPlaceholderText(/message koala/i);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '   ' } });
    expect(typed).toEqual([false]);
    fireEvent.change(box, { target: { value: 'hel' } });
    fireEvent.change(box, { target: { value: 'hello' } });
    expect(typed).toEqual([false, true]);
    fireEvent.blur(box);
    fireEvent.focus(box);
    expect(typed).toEqual([false, true, false, true]);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(typed).toEqual([false, true, false, true, false]);
  });

  it('is named among what signing out would lose while it holds a message not sent, and no more once it is sent', () => {
    render(<ChatComposer {...base} />);
    const box = screen.getByPlaceholderText(/message koala/i);
    fireEvent.change(box, { target: { value: '   ' } });
    expect(unsavedNow()).toEqual([]);
    fireEvent.change(box, { target: { value: 'Move the shop to Friday' } });
    expect(unsavedNow()).toEqual(['the message you have not sent']);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(unsavedNow()).toEqual([]);
  });

  it('renders placeholder, textarea input, and sends on Enter key', () => {
    const handleSend = vi.fn();
    render(<ChatComposer {...base} onSend={handleSend} />);

    const textarea = screen.getByPlaceholderText(/message koala/i);
    expect(textarea).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: 'List all pods' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(handleSend).toHaveBeenCalledWith('List all pods');
  });

  it('renders stop button when streaming is true', () => {
    const handleStop = vi.fn();
    render(<ChatComposer {...base} isStreaming onStop={handleStop} />);

    const stopButton = screen.getByTitle(/stop generation/i);
    expect(stopButton).toBeInTheDocument();
    fireEvent.click(stopButton);
    expect(handleStop).toHaveBeenCalled();
  });

  it('keeps a typed draft instead of clearing it if Enter is pressed while a reply is still streaming', () => {
    const handleSend = vi.fn();
    render(<ChatComposer {...base} isStreaming onSend={handleSend} />);

    const textarea = screen.getByPlaceholderText(/message koala/i);
    fireEvent.change(textarea, { target: { value: 'a follow-up question' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    expect(handleSend).not.toHaveBeenCalled();
    expect(textarea).toHaveValue('a follow-up question');
  });
});

describe('one control for who answers, one for what runs it', () => {
  it('reaches the persona editor from a single control carrying the pack and its tool count', () => {
    const onOpenPersonaDrawer = vi.fn();
    render(<ChatComposer {...base} onOpenPersonaDrawer={onOpenPersonaDrawer} toolCount={17} />);

    const control = screen.getByTitle(/pick who answers/i);
    expect(control).toHaveTextContent('Koala');
    expect(control).toHaveTextContent('17 tools');

    fireEvent.click(control);
    expect(onOpenPersonaDrawer).toHaveBeenCalled();
  });

  it('does not claim a tool count it was not given', () => {
    render(<ChatComposer {...base} />);
    expect(screen.getByTitle(/pick who answers/i)).not.toHaveTextContent(/tools/);
  });

  it('offers the model as its own control, naming what actually answers', () => {
    const onOpenModelDrawer = vi.fn();
    render(
      <ChatComposer
        {...base}
        modelLabel="[OpenRouter] anthropic/claude-opus-4"
        onOpenModelDrawer={onOpenModelDrawer}
      />,
    );

    const control = screen.getByTitle(/which model answers/i);
    expect(control).toHaveTextContent('anthropic/claude-opus-4');

    fireEvent.click(control);
    expect(onOpenModelDrawer).toHaveBeenCalled();
  });

  it('hides the model control where a surface does not offer one', () => {
    render(<ChatComposer {...base} />);
    expect(screen.queryByTitle(/which model answers/i)).not.toBeInTheDocument();
  });
});

describe('ChatComposer — attachments', () => {
  it('picks files with the paperclip, shows each uploading, and waits for them before sending', () => {
    const onAttach = vi.fn();
    const onSend = vi.fn();
    const { rerender } = render(<ChatComposer {...base} onSend={onSend} onAttach={onAttach} attachments={[{ key: 'k1', name: 'brief.pdf', state: 'uploading', share: 0.4 }]} />);
    const file = new File(['x'], 'brief.pdf');
    fireEvent.change(screen.getByLabelText('Files to attach'), { target: { files: [file] } });
    expect(onAttach).toHaveBeenCalledWith([{ path: 'brief.pdf', file }]);
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();

    rerender(<ChatComposer {...base} onSend={onSend} onAttach={onAttach} attachments={[{ key: 'k1', name: 'brief.pdf', state: 'ready', share: 1 }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(onSend).toHaveBeenCalledWith('');
  });

  it('has Koala fetch a pasted link to a gif, and leaves every other paste as words', () => {
    const onAttachLink = vi.fn(async () => ({ kept: true as const }));
    render(<ChatComposer {...base} onAttach={vi.fn()} onAttachLink={onAttachLink} />);
    const box = screen.getByRole('textbox');
    const paste = (text: string) => fireEvent.paste(box, { clipboardData: { files: [], getData: () => text } });
    expect(paste('https://pictures.example.test/party.gif?size=big')).toBe(false);
    expect(onAttachLink).toHaveBeenCalledWith('https://pictures.example.test/party.gif?size=big');
    expect(paste('look: https://pictures.example.test/party.gif')).toBe(true);
    expect(paste('https://example.test/page')).toBe(true);
    expect(onAttachLink).toHaveBeenCalledTimes(1);
  });

  it('puts the link back into the message when the gif could not be fetched, so nothing pasted is lost', async () => {
    render(<ChatComposer {...base} onAttach={vi.fn()} onAttachLink={async () => ({ kept: false, why: 'gone' })} />);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox');
    fireEvent.change(box, { target: { value: 'ha ' } });
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => 'https://pictures.example.test/party.gif' } });
    await waitFor(() => expect(box.value).toBe('ha https://pictures.example.test/party.gif'));
  });

  it('says why the attachments are held and sends nothing while they are', () => {
    const onSend = vi.fn();
    render(<ChatComposer {...base} onSend={onSend} onAttach={vi.fn()} attachmentsHeld="Loading the project these files are kept in" attachments={[{ key: 'k1', name: 'menu.txt', state: 'ready', share: 1 }]} />);
    expect(screen.getByText('Loading the project these files are kept in')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'here is the menu' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says why an attachment did not go, and lets it be removed', () => {
    const onRemoveAttachment = vi.fn();
    render(<ChatComposer {...base} onAttach={vi.fn()} onRemoveAttachment={onRemoveAttachment} attachments={[{ key: 'k1', name: 'big.zip', state: 'failed', share: 0, why: 'This project has no file server yet.' }]} />);
    expect(screen.getByTitle('Not attached: This project has no file server yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove big.zip' }));
    expect(onRemoveAttachment).toHaveBeenCalledWith('k1');
  });
});

describe('posting a gif', () => {
  const composer = (more: Partial<ComponentProps<typeof ChatComposer>> = {}) => {
    const onAttach = vi.fn();
    const onAttachGif = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><ChatComposer {...base} onAttach={onAttach} onAttachGif={onAttachGif} {...more} /></QueryClientProvider>);
    return { onAttach, onAttachGif };
  };

  it('opens the person\'s gifs from the composer, attaches the one picked and closes', async () => {
    const party = { id: 'g1', name: 'party.gif', size: 3, addedAt: '2026-12-29T10:00:00Z' };
    vi.mocked(listOwnGifs).mockResolvedValue([party]);
    const { onAttachGif } = composer();
    expect(screen.queryByRole('group', { name: 'Pick a gif' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a gif' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Post party.gif' }));
    expect(onAttachGif).toHaveBeenCalledWith(party);
    expect(screen.queryByRole('group', { name: 'Pick a gif' })).toBeNull();
  });

  it('attaches one uploaded there the way any file is, and shows one picker at a time', () => {
    vi.mocked(listOwnGifs).mockResolvedValue([]);
    const { onAttach } = composer();
    fireEvent.click(screen.getByRole('button', { name: 'Add an emoji' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a gif' }));
    expect(screen.queryByRole('group', { name: 'Pick an emoji' })).toBeNull();
    const file = new File(['GIF89a'], 'new.gif', { type: 'image/gif' });
    fireEvent.change(screen.getByLabelText('A gif to upload'), { target: { files: [file] } });
    expect(onAttach).toHaveBeenCalledWith([{ path: 'new.gif', file }]);
    expect(screen.queryByRole('group', { name: 'Pick a gif' })).toBeNull();
  });

  it('is not offered where nothing can be attached', () => {
    render(<ChatComposer {...base} />);
    expect(screen.queryByRole('button', { name: 'Add a gif' })).toBeNull();
  });

  it('says in words why a file did not go, where a phone shows it too', () => {
    composer({ attachments: [{ key: 'k1', name: 'party.gif', state: 'failed', share: 0, why: 'A gif may be 25.0 MB at most, and this one is larger' }] });
    expect(screen.getByRole('alert')).toHaveTextContent('party.gif: A gif may be 25.0 MB at most, and this one is larger');
  });
});

describe('putting an emoji in what is being written', () => {
  it('opens a picker from the composer and puts the picked emoji where the cursor is, then sends it with the words', () => {
    const onSend = vi.fn();
    render(<ChatComposer {...base} onSend={onSend} />);
    expect(screen.queryByRole('group', { name: 'Pick an emoji' })).toBeNull();
    const textarea = screen.getByPlaceholderText(/message koala/i) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'well done' } });
    textarea.setSelectionRange(4, 4);
    fireEvent.click(screen.getByRole('button', { name: 'Add an emoji' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Pick an emoji' })).getByRole('button', { name: '🎉' }));
    expect(textarea).toHaveValue('well🎉 done');
    expect(screen.queryByRole('group', { name: 'Pick an emoji' })).toBeNull();
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
    expect(onSend).toHaveBeenCalledWith('well🎉 done');
  });

  it('puts it at the end of what is written when nothing was selected, and closes the picker when its button is pressed again', () => {
    render(<ChatComposer {...base} />);
    const textarea = screen.getByPlaceholderText(/message koala/i) as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole('button', { name: 'Add an emoji' }));
    fireEvent.click(screen.getByRole('button', { name: '👍' }));
    expect(textarea).toHaveValue('👍');
    fireEvent.click(screen.getByRole('button', { name: 'Add an emoji' }));
    expect(screen.getByRole('button', { name: 'Add an emoji' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Add an emoji' }));
    expect(screen.queryByRole('group', { name: 'Pick an emoji' })).toBeNull();
  });
});

