import { User, Sparkles, ChevronDown, ChevronRight, AlertTriangle, MessageSquare, Pencil, Trash2 } from 'lucide-react';
import ConfirmDelete from '../../../../shared/components/ConfirmDelete';
import MessageReactions from './MessageReactions.js';
import { memo, useState } from 'react';
import Markdown from '../../../../shared/components/Markdown.js';
import { KoalaSpot, type KoalaMood } from '../../../../shared/components/Koala.js';
import { ToolCallTrail, type FileArtifact, type ToolCallData } from './ChatToolCallCard.js';
import { ChatParser } from '../../../../shared/chat-parser/chat-parser.js';
import MessageAttachments from './MessageAttachments.js';
import type { ChannelAddress } from '../../../projects';
import { useTypedText } from '../../../platform';

export interface ChatMessageData {
  id?: string | undefined;
  role: 'user' | 'assistant' | 'notice';
  notice?: import('../../api/chat-pack.js').ConversationNotice | undefined;
  content: string;
  reasoning?: string | undefined;
  at?: string | undefined;
  runId?: string | undefined;
  toolCalls?: ToolCallData[] | undefined;
  interruptedReason?: string | undefined;
  attachments?: import('../../../files').MessageAttachment[] | undefined;
  authorName?: string | undefined;
  reactions?: import('../../api/chat-pack.js').MessageReaction[] | undefined;
  editedAt?: string | undefined;
  deletedAt?: string | undefined;
  hidden?: 'builds' | undefined;
}

export interface MessageChanges {
  react(messageId: string, emoji: string, on: boolean): void;
  edit(messageId: string, content: string): void;
  remove(messageId: string): void;
}

export function ThinkingDisclosure({
  thoughts,
  isThinking = false,
  defaultOpen = true,
}: {
  thoughts: string[];
  isThinking?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  if (thoughts.length === 0 && !isThinking) return null;

  return (
    <div className="my-2 rounded-md border border-[var(--bark-800,#1b2620)] bg-[var(--bark-900,#111814)]/40 overflow-hidden text-xs font-sans">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-3 py-1.5 text-slate-300 hover:text-slate-100 hover:bg-[var(--bark-900,#111814)] transition-colors select-none text-xs cursor-pointer"
      >
        <div className="flex items-center gap-2">
          {isThinking ? (
            <Sparkles size={13} className="text-amber-400 animate-spin" />
          ) : (
            <Sparkles size={13} className="text-emerald-400" />
          )}
          <span className="font-medium text-slate-300">
            {isThinking ? 'Thinking & Analyzing...' : 'Thought Process & Analysis'}
          </span>
        </div>
        <div className="flex items-center gap-1 text-slate-500 text-[11px]">
          <span>{open ? 'Hide' : 'Show'}</span>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </div>
      </button>

      {open && (
        <div className="px-3 py-2 border-t border-[var(--bark-800,#1b2620)] bg-black/20 text-slate-300 space-y-1.5 text-xs leading-relaxed font-sans whitespace-pre-wrap max-h-56 overflow-y-auto">
          {thoughts.map((thought, idx) => (
            <div key={idx} className="border-l border-emerald-500/50 pl-2.5 py-0.5 text-slate-300">
              {thought}
            </div>
          ))}
          {isThinking && (
            <div className="flex items-center gap-1.5 text-amber-400/90 italic pt-0.5 text-[11px]">
              <span>Formulating response and verifying execution plan...</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const ChatMessageRow = memo(function ChatMessageRow({
  message,
  packLabel = 'Koala',
  isStreaming = false,
  onOpenDocument,
  address,
  onAskKoala,
  conversationId,
  changes,
  own = false,
}: {
  message: ChatMessageData;
  packLabel?: string;
  isStreaming?: boolean;
  onOpenDocument?: ((file: FileArtifact) => void) | undefined;
  address?: ChannelAddress | undefined;
  onAskKoala?: (() => void) | undefined;
  conversationId?: string | undefined;
  changes?: MessageChanges | undefined;
  own?: boolean | undefined;
}) {
  const isUser = message.role === 'user';
  const [draft, setDraft] = useState<string | undefined>(undefined);
  useTypedText(draft === undefined || draft === message.content ? undefined : 'a message you sent');
  const [deleting, setDeleting] = useState(false);
  const messageId = message.id;
  const deleted = Boolean(message.deletedAt);
  const hidden = message.hidden !== undefined;
  const kept = messageId !== undefined && !isStreaming && !deleted && !hidden;
  const reacts = changes && kept ? (emoji: string, on: boolean) => changes.react(messageId, emoji, on) : undefined;
  const mayChange = Boolean(changes && kept && own && isUser);
  const save = () => {
    const words = (draft ?? '').trim();
    setDraft(undefined);
    if (changes && messageId !== undefined && words !== message.content) changes.edit(messageId, words);
  };
  const mascotMood: KoalaMood = isStreaming ? 'thinking' : 'idle';

  const parsed = isUser ? ChatParser.asWritten(message.content ?? '') : ChatParser.parse(message.content ?? '');
  const allThoughts = [
    ...(message.reasoning ? [message.reasoning.trim()] : []),
    ...parsed.thoughts,
  ].filter(Boolean);

  const allToolCalls: ToolCallData[] = [
    ...(message.toolCalls ?? []),
    ...parsed.toolCalls.map((pt, i) => ({
      id: `parsed-tool-${i}`,
      name: pt.name,
      args: pt.args,
      ok: true,
    })),
  ];

  const isThinkingNow = Boolean(
    isStreaming && (
      parsed.isThinking ||
      (Boolean(message.reasoning) && !parsed.cleanContent) ||
      (!parsed.cleanContent && allToolCalls.length === 0)
    )
  );

  return (
    <div
      data-testid="chat-message"
      className={`py-4 border-b border-[var(--bark-800,#1b2620)]/50 flex gap-3.5 items-start w-full group font-sans ${
        isUser ? 'bg-[var(--bark-900,#111814)]/20' : ''
      }`}
    >
      <div className="shrink-0 w-7 h-7 rounded-md bg-[var(--bark-900,#111814)] border border-[var(--bark-700,#24332b)] flex items-center justify-center shadow-xs mt-0.5">
        {isUser ? (
          <User size={14} className="text-emerald-400" />
        ) : (
          <KoalaSpot size={20} mood={mascotMood} />
        )}
      </div>

      <div className="flex-1 min-w-0 space-y-1.5">
        <div className="flex items-center gap-2 text-xs text-slate-400 font-sans">
          <span className={`font-semibold ${isUser ? 'text-slate-200' : 'text-emerald-400'}`}>
            {isUser ? message.authorName ?? 'You' : packLabel}
          </span>
          {message.at && (
            <span className="text-slate-500 text-[11px]">
              {new Date(message.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          {message.editedAt && !deleted && (
            <span className="text-[11px] text-slate-500" data-testid="message-edited" title={`Edited ${new Date(message.editedAt).toLocaleString()}`}>edited</span>
          )}
          {address === 'koala' && !deleted && (
            <span className="text-[11px] text-emerald-400/80" data-testid="message-address">asked Koala</span>
          )}
          {mayChange && draft === undefined && !deleting && (
            <span className="ml-auto flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
              <button type="button" aria-label="Edit message" title="Edit message" onClick={() => setDraft(message.content)} className="rounded p-1 text-slate-500 hover:text-slate-200 cursor-pointer">
                <Pencil size={12} aria-hidden="true" />
              </button>
              <button type="button" aria-label="Delete message" title="Delete message" onClick={() => setDeleting(true)} className="rounded p-1 text-slate-500 hover:text-red-300 cursor-pointer">
                <Trash2 size={12} aria-hidden="true" />
              </button>
            </span>
          )}
          {address === 'channel' && !deleted && (
            <span className="flex items-center gap-1.5 text-[11px] text-slate-500" data-testid="message-address">
              <MessageSquare size={11} aria-hidden="true" />
              posted · Koala wasn&apos;t asked
              {onAskKoala && (
                <button
                  type="button"
                  onClick={onAskKoala}
                  className="text-emerald-400 hover:text-emerald-300 underline-offset-2 hover:underline cursor-pointer"
                >
                  Ask Koala
                </button>
              )}
            </span>
          )}
        </div>

        {(allThoughts.length > 0 || isThinkingNow) && (
          <ThinkingDisclosure
            thoughts={allThoughts}
            isThinking={isThinkingNow}
            defaultOpen={true}
          />
        )}

        <ToolCallTrail tools={allToolCalls} live={isStreaming} onOpenDocument={onOpenDocument} />

        {deleted && <p className="text-[13px] italic text-slate-500" data-testid="message-deleted">This message was deleted.</p>}

        {hidden && <p className="text-[13px] italic text-slate-500" data-testid="message-hidden">Koala answered about the project&apos;s builds, which your role does not show.</p>}

        {draft !== undefined && (
          <div className="space-y-1.5">
            <textarea
              aria-label="Your message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={Math.min(8, Math.max(2, draft.split('\n').length))}
              className="w-full rounded-md border border-[var(--bark-700,#24332b)] bg-[var(--bark-900,#111814)] p-2 text-[13.5px] text-slate-200 focus:border-emerald-500/70 focus:outline-none"
            />
            <div className="flex items-center gap-2 text-[12px]">
              <button type="button" onClick={save} disabled={!draft.trim() && !message.attachments?.length} className="rounded-md bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40">Save</button>
              <button type="button" onClick={() => setDraft(undefined)} className="rounded-md px-2.5 py-1 text-slate-300 hover:bg-[var(--bark-700,#24332b)] cursor-pointer">Cancel</button>
            </div>
          </div>
        )}

        {!deleted && !hidden && draft === undefined && (parsed.cleanContent || !message.attachments?.length) && (
          <div className="text-[13.5px] leading-relaxed text-slate-200 prose prose-invert max-w-none">
            {parsed.cleanContent ? (
              <Markdown asWritten={isUser}>{parsed.cleanContent}</Markdown>
            ) : isThinkingNow || allThoughts.length > 0 ? null : (
              <span className="italic text-slate-500 text-xs">[No textual response]</span>
            )}
          </div>
        )}

        {message.attachments && message.attachments.length > 0 && <MessageAttachments attachments={message.attachments} conversationId={conversationId} />}

        {deleting && changes && messageId !== undefined && (
          <ConfirmDelete
            prompt="Delete this message for everyone here? It cannot be brought back."
            confirmLabel="Delete"
            onConfirm={() => { setDeleting(false); changes.remove(messageId); }}
            onCancel={() => setDeleting(false)}
          />
        )}

        {!deleted && !isStreaming && <MessageReactions reactions={message.reactions ?? []} onReact={reacts} />}

        {message.interruptedReason && (
          <div className="mt-2 text-xs text-amber-400 bg-amber-950/40 border border-amber-800/60 rounded-lg px-3 py-2 flex items-center gap-2 select-none">
            <AlertTriangle size={14} className="shrink-0 text-amber-400" />
            <span><strong>Interrupted:</strong> {message.interruptedReason}</span>
          </div>
        )}
      </div>
    </div>
  );
});

export default ChatMessageRow;
