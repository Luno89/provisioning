import { useState } from 'react'
import { lookAtMessage } from '../../../engine'
import { Button } from '../../../../shared/components/Button'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { nothingRead } from '../../../../shared/lib/unread'
import { shownTime } from '../../../../shared/lib/shown-time'
import { useTalkSearch } from '../../hooks/useTalk'
import type { FoundMessage } from '../../api/talk'
import Reading from '../Reading'

export function SearchTalk({ projectId, onRoom, onClose }: { projectId: string; onRoom: (room: string) => void; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [words, setWords] = useState('')
  const { found, more, reading, unread } = useTalkSearch(projectId, words)
  const open = (one: FoundMessage) => {
    if (one.messageId) lookAtMessage({ conversationId: one.conversationId, messageId: one.messageId })
    onRoom(one.room)
    onClose()
  }
  return (
    <div role="search" className="flex max-h-[50%] shrink-0 flex-col border-b border-[var(--bark-600)]">
      <form
        className="flex shrink-0 items-center gap-2 border-b border-[var(--bark-700)] px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault()
          setWords(typed.trim())
        }}
        onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
      >
        <input
          type="search"
          aria-label="What to look for"
          placeholder="Words from a message or a file’s name"
          autoFocus
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          className="min-w-0 flex-1 rounded-md border border-[var(--bark-600)] bg-[var(--bark-800)] px-3 py-1.5 text-[13px] text-slate-100"
        />
        <Button submit small disabled={typed.trim() === ''}>Search</Button>
        <Button small label="Close the search" onClick={onClose}>Close</Button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-3" aria-live="polite">
        {unread && <ReadFailed unread={unread} />}
        {reading && <Reading label="Searching…" />}
        {words === '' && <p className="text-[13px] text-slate-400">Searches every room of this project that you can see.</p>}
        {found?.length === 0 && !nothingRead(unread) && <p className="text-[13px] text-slate-400">No message you can see here has “{words}”.</p>}
        {found && found.length > 0 && (
          <ul className="space-y-1">
            {found.map((one, index) => (
              <li key={one.messageId ?? `${one.conversationId} ${index}`}>
                <button type="button" onClick={() => open(one)} className="block w-full cursor-pointer rounded-md px-2 py-2 text-left hover:bg-[var(--bark-800)]">
                  <span className="block text-[11.5px] text-slate-400">
                    <span className="font-semibold text-slate-200">{one.title}</span>{one.by ? ` · ${one.by}` : ''} · {shownTime(one.at)}
                  </span>
                  <span className="block break-words text-[13px] text-slate-200">{one.said}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {more > 0 && <p className="mt-2 px-2 text-[12px] text-slate-400">{more} older {more === 1 ? 'message has' : 'messages have'} these words too. Add a word to narrow it.</p>}
      </div>
    </div>
  )
}
