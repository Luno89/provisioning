import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { socketHandlers } from '../../../../test/socket-events'
import { agentKeys, type Agent } from '../../api/agents'
import { DEFINITION_SAVED, versionKeys } from '../../api/definition-versions'
import { procedureKeys } from '../../api/procedures'
import { useDefinitionSaves, useRestoreVersion, useSaveAgent, useSaveProcedure } from './shared'

vi.mock('../../../platform', async (actual) => ({ ...(await actual<typeof import('../../../platform')>()), useSocketEvent: (await import('../../../../test/socket-events')).useSocketEvent }))
vi.mock('../../api/procedures', async (actual) => ({ ...(await actual<typeof import('../../api/procedures')>()), saveProcedure: vi.fn(), restoreProcedure: vi.fn() }))
vi.mock('../../api/agents', async (actual) => ({ ...(await actual<typeof import('../../api/agents')>()), saveAgent: vi.fn(), restoreAgent: vi.fn() }))

const procedures = await import('../../api/procedures')
const agents = await import('../../api/agents')

let client: QueryClient
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
const stale = (key: readonly unknown[]): boolean | undefined => client.getQueryState(key)?.isInvalidated
const agent = (slug: string, version: string): Agent => ({ slug, name: slug, description: '', version, contentName: `${slug}-${version}`, prompt: '', guidance: '', returns: '', failures: [], procedure: 'p', tools: [], environment: {}, mine: true })

beforeEach(() => {
  vi.clearAllMocks()
  socketHandlers.clear()
  client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(procedureKeys.one('triage'), { procedure: { id: 'triage' }, mine: true, contentName: 'a' })
  client.setQueryData(procedureKeys.one('research'), { procedure: { id: 'research' }, mine: true, contentName: 'b' })
  client.setQueryData(procedureKeys.list(), { procedures: [], unreadable: [], deleted: [] })
  client.setQueryData(agentKeys.all, [agent('koala', '1'), agent('helper', '1')])
  client.setQueryData(versionKeys.of('procedure', 'triage'), [])
  client.setQueryData(versionKeys.of('agent', 'helper'), [])
})

describe('hearing that something was saved elsewhere', () => {
  it('reads that procedure, its versions and the list again, and no other procedure', () => {
    renderHook(() => useDefinitionSaves(), { wrapper })
    act(() => { socketHandlers.get(DEFINITION_SAVED)!({ kind: 'procedure', id: 'triage', number: 4 }) })
    expect([stale(procedureKeys.one('triage')), stale(procedureKeys.list()), stale(versionKeys.of('procedure', 'triage'))]).toEqual([true, true, true])
    expect([stale(procedureKeys.one('research')), stale(agentKeys.all)]).toEqual([false, false])
  })

  it('reads the agents and that agent\'s versions again', () => {
    renderHook(() => useDefinitionSaves(), { wrapper })
    act(() => { socketHandlers.get(DEFINITION_SAVED)!({ kind: 'agent', id: 'helper', number: 2 }) })
    expect([stale(agentKeys.all), stale(versionKeys.of('agent', 'helper')), stale(procedureKeys.list())]).toEqual([true, true, false])
  })
})

describe('saving from the Studio', () => {
  it('sends which contents the procedure was edited from, and holds what was saved under its new name', async () => {
    vi.mocked(procedures.saveProcedure).mockResolvedValue({ saved: true, procedure: { id: 'triage', version: '4' } as never, contentName: 'c', problems: [] })
    const { result } = renderHook(() => useSaveProcedure(), { wrapper })
    await act(async () => { await result.current.mutateAsync({ procedure: { id: 'triage' } as never, from: 'a' }) })
    expect(procedures.saveProcedure).toHaveBeenCalledWith({ id: 'triage' }, 'a')
    expect(client.getQueryData(procedureKeys.one('triage'))).toEqual({ procedure: { id: 'triage', version: '4' }, mine: true, contentName: 'c' })
    expect(stale(versionKeys.of('procedure', 'triage'))).toBe(true)
  })

  it('reads the newest again when the save was refused because it moved on', async () => {
    vi.mocked(procedures.saveProcedure).mockResolvedValue({ saved: false, problems: [], movedOn: { error: 'saved again', newest: { number: 5, name: 'z', mine: true }, since: [] } })
    const { result } = renderHook(() => useSaveProcedure(), { wrapper })
    await act(async () => { await result.current.mutateAsync({ procedure: { id: 'triage' } as never, from: 'a' }) })
    expect([stale(procedureKeys.one('triage')), stale(versionKeys.of('procedure', 'triage'))]).toEqual([true, true])
  })

  it('holds a saved agent in the list at once, a new one beside the rest', async () => {
    const { result } = renderHook(() => useSaveAgent(), { wrapper })
    vi.mocked(agents.saveAgent).mockResolvedValueOnce(agent('helper', '2')).mockResolvedValueOnce(agent('fresh', '1'))
    await act(async () => { await result.current.mutateAsync(agent('helper', '1')) })
    await act(async () => { await result.current.mutateAsync(agent('fresh', '1')) })
    expect(client.getQueryData<Agent[]>(agentKeys.all)!.map((one) => one.contentName)).toEqual(['koala-1', 'helper-2', 'fresh-1'])
    expect(stale(versionKeys.of('agent', 'helper'))).toBe(true)
  })

  it('reads the agents again when an agent\'s save was refused because it moved on', async () => {
    vi.mocked(agents.saveAgent).mockRejectedValue(Object.assign(new Error('409'), { response: { status: 409, data: { error: 'saved again', since: [], newest: { number: 2, name: 'x', mine: true } } } }))
    const { result } = renderHook(() => useSaveAgent(), { wrapper })
    act(() => result.current.mutate(agent('helper', '1')))
    await waitFor(() => expect(stale(agentKeys.all)).toBe(true))
    expect(stale(versionKeys.of('agent', 'helper'))).toBe(true)
  })

  it('names every problem of an agent version that no longer holds together', async () => {
    vi.mocked(agents.restoreAgent).mockRejectedValue(Object.assign(new Error('400'), { response: { status: 400, data: { error: 'That version does not hold together today', problems: ['it holds "gone", which is not a tool'] } } }))
    const { result } = renderHook(() => useRestoreVersion('agent', 'helper'), { wrapper })
    act(() => result.current.mutate({ version: '1', from: undefined }))
    await waitFor(() => expect(result.current.error?.message).toBe('That version does not hold together today\nit holds "gone", which is not a tool'))
  })
})
