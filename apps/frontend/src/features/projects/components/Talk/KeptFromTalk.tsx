import { useState } from 'react'
import { Card } from '../../../../shared/components/Card'
import { Button } from '../../../../shared/components/Button'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { shownTime } from '../../../../shared/lib/shown-time'
import { useKept } from '../../hooks/useTalk'

const AT_FIRST = 5

const inWords = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`

export function KeptFromTalk({ projectId, onRoom }: { projectId: string; onRoom: (room: string) => void }) {
  const { kept, unread } = useKept(projectId)
  const [all, setAll] = useState(false)
  return (
    <Card title="Kept from the talk">
      {unread && <ReadFailed unread={unread} />}
      {kept?.length === 0 && <p className="text-[13px] text-slate-400">Nothing yet. When a talk here settles something that will matter later, Koala keeps it.</p>}
      {kept && kept.length > 0 && (
        <>
          <ul className="space-y-3">
            {(all ? kept : kept.slice(0, AT_FIRST)).map((one) => {
              const { room } = one
              return (
                <li key={one.id} className="text-[13px] text-slate-200">
                  <p className="break-words">{one.text}</p>
                  <p className="mt-0.5 text-[11.5px] text-slate-400">
                    {inWords(one.by)} · {shownTime(one.at)} · {room
                      ? <button type="button" onClick={() => onRoom(room)} className="cursor-pointer underline decoration-slate-600 hover:text-slate-200">{one.title}</button>
                      : one.title}
                  </p>
                </li>
              )
            })}
          </ul>
          {!all && kept.length > AT_FIRST && <div className="mt-3"><Button small onClick={() => setAll(true)}>Show all {kept.length}</Button></div>}
          <p className="mt-3 text-[11.5px] text-slate-400">What Koala remembers from this project’s rooms. It stays in this project.</p>
        </>
      )}
    </Card>
  )
}
