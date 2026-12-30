import { useCallback, useState } from 'react'
import { errorMessage } from '../../../api/client'
import { fetchStoredPicture, postOwnGif, uploadStoredFile } from '../../files'
import { attachmentName, attachmentPlace, gifLink, isNameTaken, numberedName, tooBigGif, type PickedFile } from '../../files'
import type { AttachmentPlace, KeptPicture, MessageAttachment, OwnGif } from '../../files'
import type { ChatProject } from '../lib/chat-composer'

export interface ChatAttachment {
  key: string
  name: string
  size: number
  state: 'uploading' | 'ready' | 'failed'
  share: number
  why?: string | undefined
  stored?: Omit<MessageAttachment, 'project'> | undefined
}

export type LinkKept = { kept: true } | { kept: false; why: string }

const heldBy =(project: ChatProject): string | undefined => {
  if (project.state === 'loading') return 'Loading the project these files are kept in'
  if (project.state === 'unreadable') return `The project these files are kept in could not be read: ${project.why}`
  return undefined
}

let counter = 0

export function useChatAttachments(project: ChatProject | undefined, conversation: () => Promise<string>) {
  const [attached, setAttached] = useState<ChatAttachment[]>([])
  const change = (key: string, patch: Partial<ChatAttachment>) => setAttached((all) => all.map((one) => (one.key === key ? { ...one, ...patch } : one)))
  const projectId = project?.id

  const added = (name: string, size: number): string => {
    counter += 1
    const key = `${Date.now()}-${counter}`
    setAttached((all) => [...all, { key, name, size, state: 'uploading', share: 0 }])
    return key
  }

  const attachKept = useCallback(async (named: string, size: number, keep: (place: AttachmentPlace) => Promise<KeptPicture>): Promise<LinkKept> => {
    const key = added(named, size)
    try {
      const kept = await keep(attachmentPlace(await conversation(), projectId, named))
      const name = kept.path.split('/').pop() ?? named
      change(key, { state: 'ready', share: 1, name, size: kept.size, stored: { fileId: kept.id, name, size: kept.size, type: kept.type } })
      return { kept: true }
    } catch (err) {
      const why = errorMessage(err)
      change(key, { state: 'failed', why })
      return { kept: false, why }
    }
  }, [projectId, conversation])

  const attachLink = useCallback(async (link: string): Promise<LinkKept> => {
    const gif = gifLink(link)
    if (!gif) return { kept: false, why: 'That is not a link to a gif' }
    return attachKept(gif.name, 0, (place) => fetchStoredPicture(place.scope, place.path, gif.url))
  }, [attachKept])

  const attachGif = useCallback(async (gif: OwnGif): Promise<void> => {
    await attachKept(gif.name, gif.size, (place) => postOwnGif(place.scope, place.path, gif.id))
  }, [attachKept])

  const attach = useCallback((picked: PickedFile[]) => {
    for (const one of picked) {
      const key = added(one.file.name, one.file.size)
      const tooBig = tooBigGif(one.file)
      if (tooBig) {
        change(key, { state: 'failed', why: tooBig })
        continue
      }
      conversation()
        .then(async (conversationId) => {
          for (let n = 1; ; n += 1) {
            const place = attachmentPlace(conversationId, projectId, one.file.name, n)
            try {
              return { ...(await uploadStoredFile(place.scope, place.path, one.file, (share) => change(key, { share }))), name: numberedName(attachmentName(one.file.name), n) }
            } catch (err) {
              if (!isNameTaken(err)) throw err
            }
          }
        })
        .then(({ id, name }) => change(key, {
          state: 'ready',
          share: 1,
          name,
          stored: { fileId: id, name, size: one.file.size, ...(one.file.type ? { type: one.file.type } : {}) },
        }))
        .catch((err: unknown) => change(key, { state: 'failed', why: errorMessage(err) }))
    }
  }, [projectId, conversation])

  const remove = useCallback((key: string) => setAttached((all) => all.filter((one) => one.key !== key)), [])
  const kept = attached.some((one) => one.state !== 'failed')
  const held = project && kept ? heldBy(project) : undefined
  const keptIn = project?.state === 'known' ? { project: { id: project.id, name: project.name } } : {}
  const ready = held ? [] : attached.flatMap((one): MessageAttachment[] => (one.state === 'ready' && one.stored ? [{ ...one.stored, ...keptIn }] : []))
  const uploading = attached.some((one) => one.state === 'uploading')
  const clear = useCallback(() => setAttached([]), [])

  return { attached, attach, attachLink, attachGif, remove, ready, uploading, held, clear }
}
