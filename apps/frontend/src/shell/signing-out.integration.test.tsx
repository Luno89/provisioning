import { afterEach, describe, expect, it } from 'vitest'
import { http, HttpResponse, interceptHttp, passthrough } from '@koala/engine-core/testing/http'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import type { AxiosError } from 'axios'
import type { Server as SocketServer } from 'socket.io'
import App from '../App'
import { createProvisioningRouter } from './router'
import { api } from '../api/client'
import { getMe, koalaQueryClient, useShellStore } from '../features/platform'
import { READ_CHANGED } from '../features/projects'
import { replacedLocation } from '../test/location'
import { startBackend } from '../test/backend/site'
import { mountEngine } from '../test/backend/engine'
import { homeOf } from '../test/backend/home'
import { projectsOf } from '../test/backend/projects'
import { pageSocketsOf, type PageSockets } from '../test/backend/sockets'
import { identityRouter } from '../../../backend/src/instances/routes/identity'
import { generateAppSigningKey, generateIdentityKey } from '../../../backend/src/instances/lib/identity-token'
import { roleFromEnv } from '../../../backend/src/platform/lib/platform-role'
import { quietAttention } from '../../../backend/src/home/testing/quiet'

let sockets: PageSockets | undefined
let io: SocketServer | undefined
const backend = await startBackend(async (site) => {
  site.api.use('/identity', identityRouter({ servesTenants: true }))
  mountEngine(site)
  await projectsOf(site)
  homeOf(site, { overview: async () => quietAttention })
  sockets = pageSocketsOf(site, roleFromEnv({ ROLE: 'root', ROOT_IDENTITY_KEY: generateIdentityKey(), ROOT_APP_SIGNING_KEY: generateAppSigningKey() }))
  io = site.io
}, { role: 'instance' })

const network = interceptHttp(http.all(/^http:\/\/127\.0\.0\.1:\d+\//, () => passthrough()))
const stood = replacedLocation()

const COUNTS = ['/home', '/talk']
const ended: string[] = []
const endedAs = (url: string | undefined, how: string | number): void => { if (url && COUNTS.includes(url)) ended.push(`${url} ${how}`) }
api.interceptors.response.use((res) => {
  endedAs(res.config.url, res.status)
  return res
}, (err: AxiosError) => {
  endedAs(err.config?.url, err.response?.status ?? err.code ?? err.message)
  throw err
})

afterEach(() => {
  cleanup()
  stood.restore()
})

describe('signing out while the page is still asking the server', () => {
  it('drops what the page was asking before the session ends, so nothing it asked is refused, and sends the browser to root to end the sign-in there', async () => {
    await backend.signIn()
    await sockets!.open()
    stood.install()
    const client = koalaQueryClient()
    render(<QueryClientProvider client={client}><App router={createProvisioningRouter(createMemoryHistory({ initialEntries: ['/settings/alerts'] }))} /></QueryClientProvider>)
    const signOut = await screen.findByRole('button', { name: 'Sign out' })
    await waitFor(() => { expect(ended.toSorted()).toEqual(['/home 200', '/talk 200']) })
    await waitFor(() => { expect(client.isFetching()).toBe(0) })
    ended.splice(0)

    const asked: string[] = []
    let sessionOver = (): void => undefined
    const over = new Promise<void>((resolve) => { sessionOver = resolve })
    network.use(...COUNTS.map((path) => http.get(`${backend.origin}/api${path}`, async () => {
      asked.push(path)
      await over
      return passthrough()
    })))
    io!.emit(READ_CHANGED, { conversationId: 'channel-shop' })
    await waitFor(() => { expect(asked.toSorted()).toEqual(COUNTS) })

    await userEvent.click(signOut)
    await waitFor(() => { expect(stood.assign).toHaveBeenCalledOnce() })
    sessionOver()

    await waitFor(() => { expect(ended).toHaveLength(COUNTS.length) })
    expect(ended.toSorted()).toEqual(['/home ERR_CANCELED', '/talk ERR_CANCELED'])
    expect(new URL(String(stood.assign.mock.calls[0]![0])).origin).toBe(new URL(backend.rootUrl).origin)
    expect(screen.queryByText('Signing you out of Koala…')).toBeTruthy()
    expect(await getMe()).toBeNull()
  })
})

const opened = async (at: string) => {
  await backend.signIn()
  await sockets!.open()
  stood.install()
  stood.assign.mockClear()
  useShellStore.setState({ notifications: [] })
  render(<QueryClientProvider client={koalaQueryClient()}><App router={createProvisioningRouter(createMemoryHistory({ initialEntries: [at] }))} /></QueryClientProvider>)
  return screen.findByRole('button', { name: 'Sign out' })
}

const refusals = (): string[] => {
  const asked: string[] = []
  network.use(http.post(`${backend.origin}/api/auth/logout`, () => {
    asked.push('logout')
    return HttpResponse.json({ error: 'The sign-in store did not answer' }, { status: 503 })
  }))
  return asked
}

const FAILED = 'Could not sign you out: The sign-in store did not answer'

describe('signing out of a page that holds text not saved yet', () => {
  it('asks first over a message typed and not sent, and keeps it when the session could not be ended', async () => {
    const signOut = await opened('/chat')
    const logouts = refusals()
    const message = await screen.findByPlaceholderText(/^Message/)
    await userEvent.type(message, 'Move the shop to Friday')
    await userEvent.click(signOut)
    expect((await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).textContent).toContain('the message you have not sent')
    expect(logouts).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByText(FAILED)).toBeTruthy()
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>(/^Message/).value).toBe('Move the shop to Friday')
    expect(await getMe()).not.toBeNull()
  })

  it('asks first over edits that were not saved, asks the server nothing when told to stay, and has the edits and the question back after a sign-out that failed', async () => {
    const signOut = await opened('/agents/agent/koala/prompt')
    const logouts = refusals()
    const prompt = await waitFor(() => {
      const [first] = screen.getAllByRole<HTMLTextAreaElement>('textbox').filter((box) => box.tagName === 'TEXTAREA' && box.value !== '')
      expect(first).toBeTruthy()
      return first!
    })
    await userEvent.type(prompt, ' Mine.')
    const typed = prompt.value
    expect(typed.endsWith(' Mine.')).toBe(true)

    await userEvent.click(signOut)
    expect((await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).textContent).toContain('are not saved. Leaving now loses them.')
    await userEvent.click(screen.getByRole('button', { name: 'Stay and keep editing' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(logouts).toEqual([])

    await userEvent.click(signOut)
    await userEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByText(FAILED)).toBeTruthy()
    expect(prompt.isConnected).toBe(true)
    expect(prompt.value).toBe(typed)
    const closing = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(closing)
    expect(closing.defaultPrevented).toBe(true)

    network.resetHandlers()
    let asksOnTheWay: boolean | undefined
    stood.assign.mockImplementationOnce(() => {
      const leaving = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(leaving)
      asksOnTheWay = leaving.defaultPrevented
    })
    await userEvent.click(signOut)
    await userEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    await waitFor(() => { expect(stood.assign).toHaveBeenCalledOnce() })
    expect(asksOnTheWay).toBe(false)
  })
})
