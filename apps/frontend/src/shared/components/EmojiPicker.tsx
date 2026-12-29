import { EMOJI } from '../lib/emoji'

export default function EmojiPicker({ label, onPick }: { label: string; onPick: (emoji: string) => void }) {
  return (
    <div role="group" aria-label={label} className="w-64 max-h-56 overflow-y-auto rounded-md border border-[var(--bark-700,#24332b)] bg-[var(--bark-900,#111814)] p-2 shadow-lg">
      {EMOJI.map((group) => (
        <div key={group.name} className="mb-1.5 last:mb-0">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{group.name}</div>
          <div className="flex flex-wrap gap-0.5">
            {group.emoji.map((emoji) => (
              <button
                key={emoji}
                type="button"
                aria-label={emoji}
                onClick={() => onPick(emoji)}
                className="h-7 w-7 cursor-pointer rounded text-[16px] leading-none hover:bg-[var(--bark-700,#24332b)]"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
