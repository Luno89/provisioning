import { isAxiosError } from 'axios'
import { api, API_BASE } from '../../../api/client'
import { apiPath } from '@koala/engine-core/url-path'
import { DROP_TYPE, dropBody } from '../../../shared/lib/drop-body'
import type { PickedFile } from '../lib/file-drop'
import type { FileScope, FileShare, OwnGif, ShareDays, StoredFile } from '../types'

export const FILE_TYPE_HEADER = 'X-File-Type'

const base = (scope: FileScope): string =>
  scope.kind === 'mine' ? '/files/mine'
    : scope.kind === 'conversation' ? apiPath`/files/conversations/${scope.conversationId}`
      : apiPath`/files/projects/${scope.projectId}`

export const scopeKey = (scope: FileScope): string => {
  if (scope.kind === 'mine') return 'mine'
  if (scope.kind === 'conversation') return `conversation:${scope.conversationId}`
  return `${scope.kind}:${scope.projectId}`
}

export const fileKeys = {
  list: (scope: FileScope, dir: string) => ['files', 'list', scopeKey(scope), dir] as const,
  all: ['files'] as const,
  search: (scope: FileScope, query: string) => ['files', 'search', scopeKey(scope), query] as const,
  shares: ['files', 'shares'] as const,
  gifs: ['files', 'gifs'] as const,
}

export const listStoredFiles = (scope: FileScope, dir: string): Promise<StoredFile[]> =>
  api.get<StoredFile[]>(`${base(scope)}/list`, { params: { dir } }).then((r) => r.data)

export const uploadStoredFile = (scope: FileScope, path: string, file: Blob, onProgress?: (share: number) => void, replace = false): Promise<{ path: string; id: string }> =>
  api.put<{ path: string; id: string }>(`${base(scope)}/content`, file, {
    params: replace ? { path, replace: '1' } : { path },
    headers: { 'Content-Type': 'application/octet-stream', [FILE_TYPE_HEADER]: file.type || 'application/octet-stream' },
    timeout: 0,
    maxBodyLength: Infinity,
    onUploadProgress: (event) => onProgress?.(event.total ? event.loaded / event.total : 0),
  }).then((r) => r.data)

export interface KeptPicture {
  id: string
  path: string
  size: number
  type: string
}

export const fetchStoredPicture = (scope: FileScope, path: string, url: string): Promise<KeptPicture> =>
  api.post<KeptPicture>(`${base(scope)}/fetched`, { path, url }, { timeout: 0 }).then((r) => r.data)

export const listOwnGifs = (): Promise<OwnGif[]> =>
  api.get<OwnGif[]>('/files/gifs').then((r) => r.data)

export const postOwnGif = (scope: FileScope, path: string, gif: string): Promise<KeptPicture> =>
  api.post<KeptPicture>(`${base(scope)}/gif`, { path, gif }, { timeout: 0 }).then((r) => r.data)

export const removeOwnGif = (id: string): Promise<{ id: string }> =>
  api.delete<{ id: string }>(apiPath`/files/gifs/${id}`).then((r) => r.data)

export const ownGifUrl = (id: string): string => API_BASE + apiPath`/files/stored/${id}?inline=1`

export const dropStoredFiles =(scope: FileScope, dir: string, picked: readonly PickedFile[], replace: boolean, onProgress?: (share: number) => void): Promise<{ files: { path: string; id: string }[] }> =>
  api.post<{ files: { path: string; id: string }[] }>(`${base(scope)}/drop`, dropBody({ dir, replace }, picked), {
    headers: { 'Content-Type': DROP_TYPE },
    timeout: 0,
    maxBodyLength: Infinity,
    onUploadProgress: (event) => onProgress?.(event.total ? event.loaded / event.total : 0),
  }).then((r) => r.data)

export const storedRoom = (): Promise<{ free: number }> =>
  api.get<{ free: number }>('/files/room').then((r) => r.data)

export const removeStoredFile = (scope: FileScope, path: string): Promise<{ path: string }> =>
  api.delete<{ path: string }>(`${base(scope)}/content`, { params: { path } }).then((r) => r.data)

export const moveStoredFile = (scope: FileScope, from: string, to: string): Promise<{ path: string }> =>
  api.post<{ path: string }>(`${base(scope)}/move`, { from, to }).then((r) => r.data)

export const storedFileUrl = (scope: FileScope, path: string, inline = false): string =>
  API_BASE + base(scope) + (inline ? apiPath`/content?path=${path}&inline=1` : apiPath`/content?path=${path}`)

export const makeStoredFolder = (scope: FileScope, path: string): Promise<{ path: string }> =>
  api.post<{ path: string }>(`${base(scope)}/folder`, { path }).then((r) => r.data)

export const searchStoredFiles = (scope: FileScope, query: string): Promise<StoredFile[]> =>
  api.get<StoredFile[]>(`${base(scope)}/search`, { params: { q: query } }).then((r) => r.data)

export const shareStoredFile = (scope: FileScope, path: string, days: ShareDays): Promise<FileShare> =>
  api.post<FileShare>(`${base(scope)}/shares`, { path, days }).then((r) => r.data)

export const listFileShares = (): Promise<FileShare[]> =>
  api.get<FileShare[]>('/files/shares').then((r) => r.data)

export const revokeFileShare = (id: string): Promise<{ id: string }> =>
  api.delete<{ id: string }>(apiPath`/files/shares/${id}`).then((r) => r.data)

export const shareUrl = (token: string, origin: string): string => new URL(API_BASE + apiPath`/share/${token}`, origin).toString()

export const readStoredText = (scope: FileScope, path: string): Promise<string> =>
  api.get<string>(`${base(scope)}/content`, { params: { path, inline: '1' }, responseType: 'text', transformResponse: (raw: unknown) => raw }).then((r) => String(r.data))

export const isNameTaken = (err: unknown): boolean =>
  isAxiosError(err) && err.response?.status === 409 && (err.response.data as { exists?: unknown } | undefined)?.exists === true
