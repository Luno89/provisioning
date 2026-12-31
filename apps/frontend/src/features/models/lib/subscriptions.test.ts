import { describe, expect, it } from 'vitest'
import type { LocalAgentDevice } from '../../machines'
import { subscriptionRows } from './subscriptions'

const device = (over: Partial<LocalAgentDevice>): LocalAgentDevice => ({ id: 'desk', name: 'desk', rootDir: '/koala', createdAt: 't', online: true, agents: [], manualAgents: [], agentSignIns: {}, hiddenFolders: [], ...over })

describe('the coding agents a person\'s subscriptions come through', () => {
  it('lists each machine\'s agents with the machine and how many models each brings', () => {
    const rows = subscriptionRows([device({ agents: [{ id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found', models: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }] })])
    expect(rows).toEqual([{ key: 'desk/claude-code', title: 'Claude Code', machineId: 'desk', machineName: 'desk', tone: 'good', detail: 'ready on desk · 2 models', needsSignIn: false }])
  })

  it('says an agent that has to be told how to sign in runs nothing until it is', () => {
    const goose = { id: 'goose', title: 'Goose', state: 'ready' as const, source: 'found' as const, noSession: 'it is not signed in', signIn: [{ id: 'key', name: 'An API key' }] }
    const [row] = subscriptionRows([device({ agents: [goose] })])
    expect(row).toMatchObject({ tone: 'warn', detail: 'on desk · not signed in, so it runs nothing', needsSignIn: true })
    const [chosen] = subscriptionRows([device({ agents: [goose], agentSignIns: { goose: 'key' } })])
    expect(chosen).toMatchObject({ tone: 'good', needsSignIn: false })
  })

  it('says why an agent that is not ready is not, in the machine\'s words', () => {
    const [row] = subscriptionRows([device({ agents: [{ id: 'codex', title: 'Codex', state: 'needs-adapter', source: 'found', reason: 'its adapter is not installed' }] })])
    expect(row).toMatchObject({ tone: 'warn', detail: 'on desk · not ready: its adapter is not installed', needsSignIn: false })
  })

  it('says an agent on a machine that is offline cannot run now', () => {
    const [row] = subscriptionRows([device({ online: false, agents: [{ id: 'claude-code', title: 'Claude Code', state: 'ready', source: 'found', models: [{ id: 'a', name: 'A' }] }] })])
    expect(row).toMatchObject({ tone: 'off', detail: 'on desk, which is offline · 1 model' })
  })

  it('names an agent as the machine names it, and lists none for a machine with none', () => {
    expect(subscriptionRows([device({ agents: [{ id: 'x', title: 'X', name: 'X Pro', state: 'ready', source: 'by-hand' }] })])[0]?.title).toBe('X Pro')
    expect(subscriptionRows([device({})])).toEqual([])
  })
})
