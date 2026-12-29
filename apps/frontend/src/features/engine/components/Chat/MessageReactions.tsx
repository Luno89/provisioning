import { SmilePlus } from 'lucide-react';
import { useState } from 'react';
import EmojiPicker from '../../../../shared/components/EmojiPicker';
import type { MessageReaction } from '../../api/chat-pack.js';

const listed = (names: readonly string[]): string =>
  (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

const whoReacted =(reaction: MessageReaction): string =>
  `${listed([...(reaction.mine ? ['You'] : []), ...reaction.names])} reacted with ${reaction.emoji}`;

const CHIP = 'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[12px] leading-none';

export default function MessageReactions({ reactions, onReact }: {
  reactions: readonly MessageReaction[];
  onReact?: ((emoji: string, on: boolean) => void) | undefined;
}) {
  const [picking, setPicking] = useState(false);
  if (reactions.length === 0 && !onReact) return null;
  return (
    <div className="relative flex flex-wrap items-center gap-1.5 pt-0.5" data-testid="message-reactions">
      {reactions.map((reaction) => (onReact ? (
        <button
          key={reaction.emoji}
          type="button"
          aria-pressed={reaction.mine}
          title={whoReacted(reaction)}
          onClick={() => onReact(reaction.emoji, !reaction.mine)}
          className={`${CHIP} cursor-pointer ${reaction.mine ? 'border-emerald-500/70 bg-emerald-950/50 text-emerald-200' : 'border-[var(--bark-700,#24332b)] text-slate-300 hover:border-slate-500'}`}
        >
          {reaction.emoji} {reaction.count}
        </button>
      ) : (
        <span key={reaction.emoji} title={whoReacted(reaction)} className={`${CHIP} border-[var(--bark-700,#24332b)] text-slate-300`}>
          {reaction.emoji} {reaction.count}
        </span>
      )))}
      {onReact && (
        <button
          type="button"
          aria-label="Add a reaction"
          aria-expanded={picking}
          title="Add a reaction"
          onClick={() => setPicking((open) => !open)}
          className={`rounded-full p-1 text-slate-500 hover:text-slate-200 cursor-pointer ${reactions.length === 0 && !picking ? 'opacity-0 group-hover:opacity-100 focus:opacity-100' : ''}`}
        >
          <SmilePlus size={14} aria-hidden="true" />
        </button>
      )}
      {onReact && picking && (
        <div className="absolute left-0 top-full z-20 mt-1">
          <EmojiPicker label="Pick a reaction" onPick={(emoji) => { setPicking(false); onReact(emoji, true); }} />
        </div>
      )}
    </div>
  );
}
