import axios, { CanceledError, type InternalAxiosRequestConfig } from 'axios'

declare global {
  interface ImportMetaEnv {
    readonly VITE_API_BASE?: string
    readonly VITE_SOCKET_URL?: string
  }
}

export interface BackendAddress {
  apiBase: string
  socketUrl: string
  origin: string
}

export function backendAddress(given: { apiBase?: string | undefined; socketUrl?: string | undefined; dev: boolean; pageOrigin: string }): BackendAddress {
  const apiBase = given.apiBase || (given.dev ? 'http://localhost:3001/api' : '/api')
  const origin = new URL(apiBase, given.pageOrigin).origin
  return { apiBase, origin, socketUrl: given.socketUrl || origin }
}

const address = backendAddress({
  apiBase: import.meta.env.VITE_API_BASE,
  socketUrl: import.meta.env.VITE_SOCKET_URL,
  dev: import.meta.env.DEV,
  pageOrigin: typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
})

export const API_BASE: string = address.apiBase
export const SOCKET_URL: string = address.socketUrl
export const BACKEND_ORIGIN: string = address.origin

export const SITE_BASE: string = API_BASE.replace(/\/api$/, '')

export const api = axios.create({
  baseURL: API_BASE,
  withCredentials: true,
})

export interface HeldReads {
  askAgain: () => void
  drop: () => void
}

let reads = new AbortController()
let askedAgain: Promise<boolean> | undefined
const outcomes = new WeakMap<object, Promise<boolean>>()

const sent = (config: InternalAxiosRequestConfig): InternalAxiosRequestConfig => {
  config.signal = reads.signal
  return config
}

api.interceptors.request.use((config) => {
  if (config.method !== 'get') return config
  if (!askedAgain) return sent(config)
  return askedAgain.then((again) => {
    if (again) return sent(config)
    throw new CanceledError(undefined, config)
  })
})

api.interceptors.response.use(undefined, async (err: unknown) => {
  const dropped = axios.isCancel(err) ? (err as CanceledError<unknown>).config : undefined
  if (dropped?.signal && await outcomes.get(dropped.signal)) return api.request(dropped)
  throw err
})

export function holdReads(): HeldReads {
  let decide: (again: boolean) => void = () => undefined
  askedAgain = new Promise((resolve) => { decide = resolve })
  outcomes.set(reads.signal, askedAgain)
  reads.abort()
  reads = new AbortController()
  const over = (again: boolean) => () => {
    askedAgain = undefined
    decide(again)
  }
  return { askAgain: over(true), drop: over(false) }
}

export const site = axios.create({
  baseURL: SITE_BASE,
  withCredentials: true,
})

export const serverError = (err: unknown): string | undefined =>
  (err as { response?: { data?: { error?: string } } } | undefined)?.response?.data?.error

export const isMissing = (err: unknown): boolean =>
  (err as { response?: { status?: number } } | undefined)?.response?.status === 404

export const noneWhenMissing = (err: unknown): null => {
  if (isMissing(err)) return null
  throw err
}

const errorIdOf = (err: unknown): string | undefined =>
  (err as { response?: { data?: { errorId?: string } } } | undefined)?.response?.data?.errorId

export const errorMessage = (err: unknown): string => {
  const said = serverError(err)
  const errorId = errorIdOf(err)
  if (said !== undefined) return errorId ? `${said} (error id ${errorId})` : said
  return (err as { message?: string } | undefined)?.message ?? 'Something went wrong.'
}

export const everythingWrong = (err: unknown): string[] => [
  errorMessage(err),
  ...((err as { response?: { data?: { problems?: string[] } } } | undefined)?.response?.data?.problems ?? []),
]

