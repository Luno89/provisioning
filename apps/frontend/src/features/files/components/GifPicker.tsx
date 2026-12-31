import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Upload, X } from 'lucide-react'
import { errorMessage } from '../../../api/client'
import { fileKeys, listOwnGifs, ownGifUrl, removeOwnGif } from '../api/files'
import { pickedFiles, type PickedFile } from '../lib/file-drop'
import { MOST_GIF } from '../lib/gifs'
import type { OwnGif } from '../types'

export default function GifPicker({ onPick, onUpload }: { onPick: (gif: OwnGif) => void; onUpload: (picked: PickedFile[]) => void }) {
  const box = useRef<HTMLInputElement>(null)
  const client = useQueryClient()
  const own = useQuery({ queryKey: fileKeys.gifs, queryFn: listOwnGifs, refetchOnMount: 'always' })
  const remove = useMutation({ mutationFn: removeOwnGif, onSuccess: () => client.invalidateQueries({ queryKey: fileKeys.gifs }) })
  const wrong = own.error ? `Your gifs could not be read: ${errorMessage(own.error)}` : remove.error ? errorMessage(remove.error) : undefined

  return (
    <div role="group" aria-label="Pick a gif" className="w-72 max-w-[calc(100vw-3rem)] rounded-md border border-[var(--bark-700,#24332b)] bg-[var(--bark-900,#111814)] p-2 shadow-lg">
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => box.current?.click()}
          className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--bark-700,#24332b)] px-2 py-1 text-xs text-slate-200 hover:text-white"
        >
          <Upload size={12} /> Upload a gif
        </button>
        <span className="text-[11px] text-slate-500">Up to {MOST_GIF}</span>
        <input
          ref={box}
          type="file"
          accept="image/gif,.gif"
          hidden
          aria-label="A gif to upload"
          onChange={(event) => { const picked = pickedFiles(event.target.files); event.target.value = ''; if (picked.length) onUpload(picked) }}
        />
      </div>
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Your gifs</div>
      {wrong && <p role="alert" className="mb-1 text-[11px] text-red-300">{wrong}</p>}
      {own.isPending && <p className="text-[11px] text-slate-500">Loading your gifs…</p>}
      {own.data?.length === 0 && <p className="text-[11px] text-slate-500">You have no gifs yet. One you upload is kept here to post again.</p>}
      {own.data && own.data.length > 0 && (
        <ul className="grid max-h-56 grid-cols-3 gap-1 overflow-y-auto">
          {own.data.map((gif) => (
            <li key={gif.id} className="relative">
              <button type="button" aria-label={`Post ${gif.name}`} title={gif.name} onClick={() => onPick(gif)} className="block h-20 w-full cursor-pointer overflow-hidden rounded bg-[var(--bark-950,#090d0b)]">
                <img src={ownGifUrl(gif.id)} alt={gif.name} loading="lazy" className="h-full w-full object-cover" />
              </button>
              <button
                type="button"
                aria-label={`Remove ${gif.name} from your gifs`}
                title="Remove from your gifs; messages that have it keep it"
                disabled={remove.isPending}
                onClick={() => remove.mutate(gif.id)}
                className="absolute right-0.5 top-0.5 cursor-pointer rounded bg-black/70 p-1 text-slate-300 hover:text-white"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
