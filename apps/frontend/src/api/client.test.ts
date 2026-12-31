import { describe, it, expect, vi } from 'vitest'
import { CanceledError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { api, errorMessage, everythingWrong, API_BASE, backendAddress, holdReads, noneWhenMissing } from './client'

describe('the shared api client', () => {
  it('carries credentials, so no call site has to remember to', () => {
    expect(api.defaults.withCredentials).toBe(true)
  })

  it('has one base URL', () => {
    expect(api.defaults.baseURL).toBe(API_BASE)
  })

})

describe('reads held while a session ends', () => {
  const server = () => {
    const reached: string[] = []
    const answers = new Map<string, () => void>()
    const adapter = (config: InternalAxiosRequestConfig) => new Promise<AxiosResponse>((resolve, reject) => {
      reached.push(config.url!)
      const signal = config.signal as AbortSignal | undefined
      signal?.addEventListener('abort', () => { reached.push(`${config.url!} dropped`); reject(new CanceledError(undefined, config)) })
      answers.set(config.url!, () => { resolve({ data: config.url, status: 200, statusText: 'OK', headers: {}, config }) })
    })
    return { reached, adapter, answer: (url: string) => { answers.get(url)!() } }
  }

  it('drops the reads under way and lets a change go on, sends no new read, and asks for all of them again when the session lives on', async () => {
    const { reached, adapter, answer } = server()
    const under = api.get<string>('/read', { adapter })
    const change = api.post<string>('/change', {}, { adapter })
    await vi.waitFor(() => { expect(reached).toHaveLength(2) })
    const held = holdReads()
    const later = api.get<string>('/read-later', { adapter })
    answer('/change')
    expect((await change).data).toBe('/change')
    expect(reached.splice(0)).toEqual(['/read', '/change', '/read dropped'])

    held.askAgain()
    await vi.waitFor(() => { expect(reached.toSorted()).toEqual(['/read', '/read-later']) })
    answer('/read')
    answer('/read-later')
    expect([(await under).data, (await later).data]).toEqual(['/read', '/read-later'])
  })

  it('never sends what was held once the session ended, and sends what is asked after that', async () => {
    const { reached, adapter, answer } = server()
    const under = api.get('/read', { adapter })
    await vi.waitFor(() => { expect(reached).toHaveLength(1) })
    const held = holdReads()
    const later = api.get('/read-later', { adapter })
    await vi.waitFor(() => { expect(reached).toEqual(['/read', '/read dropped']) })
    held.drop()
    expect((await Promise.allSettled([under, later])).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
    const signedOut = api.get<string>('/sign-in', { adapter })
    await vi.waitFor(() => { expect(reached).toEqual(['/read', '/read dropped', '/sign-in']) })
    answer('/sign-in')
    expect((await signedOut).data).toBe('/sign-in')
  })
})

describe('errorMessage', () => {
  it("prefers the server's own message", () => {
    expect(errorMessage({ response: { data: { error: 'That provider is not configured.' } } }))
      .toBe('That provider is not configured.')
  })

  it('gives the error id the server logged a failure under, so the person can quote it', () => {
    expect(errorMessage({ response: { data: { error: 'Something went wrong on our side; give this error id if you report it', errorId: '8cf64315-ccd2-406d-9e22-e75f0ed1e4ae' } } }))
      .toBe('Something went wrong on our side; give this error id if you report it (error id 8cf64315-ccd2-406d-9e22-e75f0ed1e4ae)')
  })

  it('falls back to the transport error when there is no response at all', () => {
    expect(errorMessage({ message: 'Network Error' })).toBe('Network Error')
  })

  it('never returns undefined, whatever it is handed', () => {
    expect(errorMessage(undefined)).toBe('Something went wrong.')
    expect(errorMessage(null)).toBe('Something went wrong.')
    expect(errorMessage({})).toBe('Something went wrong.')
    expect(errorMessage({ response: {} })).toBe('Something went wrong.')
  })
})

describe('everythingWrong', () => {
  it('says why something was refused and then each problem the server found', () => {
    expect(everythingWrong({ response: { data: { error: 'The agent does not hold together', problems: ['it has no name', 'it has no prompt'] } } }))
      .toEqual(['The agent does not hold together', 'it has no name', 'it has no prompt'])
  })

  it('is the message alone when the server listed no problems, or never answered', () => {
    expect(everythingWrong({ response: { data: { error: 'Not today' } } })).toEqual(['Not today'])
    expect(everythingWrong(new Error('Network Error'))).toEqual(['Network Error'])
  })
})

describe('noneWhenMissing', () => {
  it('takes a route this backend does not serve as nothing there', () => {
    expect(noneWhenMissing({ response: { status: 404 } })).toBeNull()
  })

  it('lets every other failure through', () => {
    const down = { response: { status: 502 } }
    expect(() => noneWhenMissing(down)).toThrow()
    expect(() => noneWhenMissing(new Error('Network Error'))).toThrow('Network Error')
  })
})

describe('where the backend is', () => {
  it('is the page\'s own origin in a built app, so a deployed one never calls the visitor\'s localhost', () => {
    expect(backendAddress({ dev: false, pageOrigin: 'https://luno.nowrinkles.dev' })).toEqual({
      apiBase: '/api', origin: 'https://luno.nowrinkles.dev', socketUrl: 'https://luno.nowrinkles.dev',
    })
  })

  it('is the dev backend on :3001 while developing', () => {
    expect(backendAddress({ dev: true, pageOrigin: 'http://localhost:5173' })).toEqual({
      apiBase: 'http://localhost:3001/api', origin: 'http://localhost:3001', socketUrl: 'http://localhost:3001',
    })
  })

  it('is whatever the build was told, when it was told', () => {
    expect(backendAddress({ apiBase: 'http://localhost:3002/api', dev: true, pageOrigin: 'http://localhost:5174' }).origin).toBe('http://localhost:3002')
    expect(backendAddress({ socketUrl: 'http://sockets.test', dev: false, pageOrigin: 'https://a.test' }).socketUrl).toBe('http://sockets.test')
  })
})
