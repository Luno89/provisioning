import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AutoModeSwitch from './AutoModeSwitch'
import { useAgentAutoMode, useTreeAutoMode } from '../hooks/useAutoMode'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../api/auto-mode', async (orig) => ({ ...(await orig<typeof import('../api/auto-mode')>()), listAutoModeAgents: vi.fn() }))
vi.mock('../../projects', async (orig) => ({ ...(await orig<typeof import('../../projects')>()), listTrees: vi.fn() }))
const { listAutoModeAgents } = await import('../api/auto-mode')
const { listTrees } = await import('../../projects')

const queries = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function AgentSwitch() {
  return <AutoModeSwitch state={useAgentAutoMode('koala')} label="Auto mode for Koala" explain="Koala's calls are not asked about." />
}

function TreeSwitch() {
  return <AutoModeSwitch state={useTreeAutoMode('t1')} label="Auto mode for this tree" explain="Its runs are not asked about." />
}

describe('the auto mode switch', () => {
  it('says it could not read which agents are in auto mode, with Try again, and offers the switch once Koala answers', async () => {
    vi.mocked(listAutoModeAgents).mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue(['koala'])
    render(<QueryClientProvider client={queries()}><AgentSwitch /></QueryClientProvider>)
    await saysItCouldNotRead('agents in auto mode', 'Request failed with status code 502', async () => expect(await screen.findByRole('checkbox', { name: 'Auto mode for Koala' })).toBeChecked())
  })

  it('says it could not read the trees, with Try again, and offers the switch once Koala answers', async () => {
    vi.mocked(listTrees).mockRejectedValueOnce(new Error('Request failed with status code 503')).mockResolvedValue([{ id: 't1', autoMode: true }] as never)
    render(<QueryClientProvider client={queries()}><TreeSwitch /></QueryClientProvider>)
    await saysItCouldNotRead('trees', 'Request failed with status code 503', async () => expect(await screen.findByRole('checkbox', { name: 'Auto mode for this tree' })).toBeChecked())
  })
})
