import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../api/client', async (importOriginal) => (await import('../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post', 'put', 'delete'))

import { api } from '../../api/client'
import {
  deleteLocalAgentDevice, dismissMachineJoin, getMachineRemoval, installMachineAdapter, listMachineModels, putKoalaOn, removeMachineModel, setHiddenFolders,
  setMachineAgentSignIn, setMachineAgents,
} from './api'

const get = vi.mocked(api.get)
const post = vi.mocked(api.post)
const put = vi.mocked(api.put)
const del = vi.mocked(api.delete)

const MACHINE = { id: 'desk 1', agentSignIns: { antigravity: 'oauth-personal' } }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('downloaded models machine api', () => {
  it('requests a machine\'s downloaded models list', async () => {
    const payload = { totalBytes: 512, models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 512, complete: true, usedBy: [] }] }
    get.mockResolvedValue({ data: payload })
    await expect(listMachineModels('dev-1')).resolves.toEqual(payload)
    expect(get).toHaveBeenCalledWith('/mesh/local-agents/dev-1/models')
  })

  it('requests removing one cached model from a machine with encoded path segments', async () => {
    del.mockResolvedValue({ data: { removed: true } })
    await expect(removeMachineModel('dev-1', 'vllm-model-cache', 'acme-tiny')).resolves.toEqual({ removed: true })
    expect(del).toHaveBeenCalledWith('/mesh/local-agents/dev-1/models/vllm-model-cache/acme-tiny')
  })
})

describe('a machine\'s agents, as the browser asks for them', () => {
  it('keeps how an agent signs in on the machine, answering with the machine as it now is', async () => {
    put.mockResolvedValue({ data: MACHINE })
    await expect(setMachineAgentSignIn('desk 1', 'antigravity', 'oauth-personal')).resolves.toEqual(MACHINE)
    expect(put).toHaveBeenCalledWith('/mesh/local-agents/desk%201/agents/antigravity/sign-in', { method: 'oauth-personal' })
  })

  it('asks the machine to install an agent\'s adapter, answering with what the install said', async () => {
    post.mockResolvedValue({ data: { ok: true, output: 'installed claude-acp' } })
    await expect(installMachineAdapter('desk 1', 'claude-code')).resolves.toEqual({ ok: true, output: 'installed claude-acp' })
    expect(post).toHaveBeenCalledWith('/mesh/local-agents/desk%201/agents/claude-code/install', {})
  })

  it('saves the agents added by hand, answering with the machine as it now is', async () => {
    put.mockResolvedValue({ data: MACHINE })
    const agents = [{ id: 'goose', command: 'goose', args: ['acp'] }]
    await expect(setMachineAgents('desk 1', agents)).resolves.toEqual(MACHINE)
    expect(put).toHaveBeenCalledWith('/mesh/local-agents/desk%201/agents', { agents })
  })
})

describe('a machine on the account, as the browser asks for it', () => {
  it('hides the folders named on the machine it names, answering with the machine as it now is', async () => {
    put.mockResolvedValue({ data: MACHINE })
    await expect(setHiddenFolders('desk 1', ['~/private'])).resolves.toEqual(MACHINE)
    expect(put).toHaveBeenCalledWith('/mesh/local-agents/desk%201/hidden-folders', { folders: ['~/private'] })
  })

  it('reads what removing the machine it names would take with it', async () => {
    get.mockResolvedValue({ data: { projects: [{ id: 'p1', name: 'Shop' }] } })
    await expect(getMachineRemoval('desk 1')).resolves.toEqual({ projects: [{ id: 'p1', name: 'Shop' }] })
    expect(get).toHaveBeenCalledWith('/mesh/local-agents/desk%201/removal')
  })

  it('removes the machine it names', async () => {
    del.mockResolvedValue({ data: { removed: true } })
    await expect(deleteLocalAgentDevice('desk 1')).resolves.toEqual({ removed: true })
    expect(del).toHaveBeenCalledWith('/mesh/local-agents/desk%201')
  })

  it('puts Koala on the machine it names, under the name the page sends', async () => {
    post.mockResolvedValue({ data: { placing: true } })
    await expect(putKoalaOn('desk 1', 'home')).resolves.toEqual({ placing: true })
    expect(post).toHaveBeenCalledWith('/my-machines/desk%201/koala', { name: 'home' })
  })

  it('dismisses the join it names', async () => {
    del.mockResolvedValue({ data: { dismissed: true } })
    await expect(dismissMachineJoin('join 1')).resolves.toEqual({ dismissed: true })
    expect(del).toHaveBeenCalledWith('/my-machines/joins/join%201')
  })
})
