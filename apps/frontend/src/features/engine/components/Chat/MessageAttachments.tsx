import { useState } from 'react'
import { Paperclip } from 'lucide-react'
import { isShownPicture, sentAttachmentPlace, storedFileUrl } from '../../../files'
import { sizeText } from '../../../files'
import type { FileScope, MessageAttachment } from '../../../files'

const chip = 'flex max-w-[280px] items-center gap-1 rounded border border-[var(--bark-700,#24332b)] bg-[var(--bark-800,#1b2620)] py-0.5 pl-2 pr-2 text-[11px]'

function SentFile({ attachment, place }: { attachment: MessageAttachment; place: { scope: FileScope; path: string } }) {
  const [notShown, setNotShown] = useState(false)
  if (isShownPicture(attachment) && !notShown) {
    const shown = storedFileUrl(place.scope, place.path, true)
    return (
      <a href={shown} target="_blank" rel="noreferrer" title={attachment.name} className="block max-w-full">
        <img src={shown} alt={attachment.name} onError={() => setNotShown(true)} className="max-h-72 max-w-full rounded border border-[var(--bark-700,#24332b)] sm:max-w-sm" />
      </a>
    )
  }
  return (
    <a
      href={storedFileUrl(place.scope, place.path)}
      title={`${place.path}${attachment.project ? ` in ${attachment.project.name}'s files` : ' in this chat\'s files'}`}
      className={`${chip} text-slate-300 hover:text-white`}
    >
      <Paperclip size={10} className="shrink-0 text-emerald-400" />
      <span className="truncate">{attachment.name}</span>
      {notShown && <span className="shrink-0 text-[10px] text-slate-500">could not be shown</span>}
      {attachment.size !== undefined && <span className="shrink-0 text-[10px] text-slate-500">{sizeText(attachment.size)}</span>}
    </a>
  )
}

export default function MessageAttachments({ attachments, conversationId }: { attachments: readonly MessageAttachment[]; conversationId?: string | undefined }) {
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="message-attachments">
      {attachments.map((attachment, index) => {
        const place = sentAttachmentPlace(attachment, conversationId)
        if (place) return <SentFile key={attachment.fileId ?? `${attachment.name}-${index}`} attachment={attachment} place={place} />
        const why = attachment.fileId ? 'cannot be opened here' : 'no longer available'
        return (
          <span key={`${attachment.name}-${index}`} title={`${attachment.name}: ${why}`} className={`${chip} text-slate-500`}>
            <Paperclip size={10} className="shrink-0 text-slate-600" />
            <span className="truncate">{attachment.name}</span>
            <span className="shrink-0 text-[10px]">{why}</span>
          </span>
        )
      })}
    </div>
  )
}
