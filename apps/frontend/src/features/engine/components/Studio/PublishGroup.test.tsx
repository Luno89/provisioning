import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { GroupDefinition, Procedure } from '@koala/agent-engine/procedure'
import { api } from '../../../../api/client'
import { Queried } from '../../../../test/queried'
import { refused } from '../../../../test/refused'
import { starterProcedure } from '../../lib/procedure-drafts'
import PublishGroup from './PublishGroup'

vi.mock('../../../../api/client', async (importOriginal) => (await import('../../../../test/mocked-api')).mockedApi(importOriginal, 'get', 'post'))

const post = vi.mocked(api.post)

const extension = (id: string, title: string, authored = true) => ({ id, title, describe: '', version: '1', enabled: true, alwaysOn: false, authored, latest: [], requires: [], operations: [], groups: [], tools: [], personas: [], procedures: [] })
const group = { ...starterProcedure('weigh', 'Weigh it'), id: 'weigh', title: 'Weigh it' } as unknown as GroupDefinition
const procedure: Procedure = { ...starterProcedure('mine', 'Mine'), groups: [group] }

const open = async () => {
  const told = { onChange: vi.fn(), onShowGroup: vi.fn(), onAnnounce: vi.fn() }
  render(<PublishGroup procedure={procedure} group={group} {...told} />, { wrapper: Queried })
  fireEvent.click(screen.getByRole('button', { name: 'Publish as operation' }))
  await screen.findByRole('option', { name: 'First' })
  return told
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.get).mockResolvedValue({ data: [extension('first', 'First'), extension('second', 'Second'), extension('built-in', 'Built in', false)] })
})

describe('publishing a group from the Studio', () => {
  it('publishes into the extension picked, never one the person did not write, and puts the published one in the procedure', async () => {
    post.mockResolvedValue({ data: { id: 'second.weigh-it@1', version: 1, moved: ['Delivery'] } })
    const told = await open()
    expect(screen.queryByRole('option', { name: 'Built in' })).toBeNull()

    fireEvent.change(screen.getByLabelText('Extension to publish into'), { target: { value: 'second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))

    await waitFor(() => expect(told.onShowGroup).toHaveBeenCalledWith('second.weigh-it@1'))
    expect(post.mock.calls).toEqual([['/engine/extensions/second/operations', { name: 'weigh-it', group }]])
    expect((told.onChange.mock.calls[0]![0] as Procedure).groups).toEqual([])
    expect(told.onAnnounce).toHaveBeenCalledWith('Published as second.weigh-it@1. Delivery moved onto it. This procedure uses it now — save to keep that.')
  })

  it('leaves the procedure as it is and says why when the server refuses', async () => {
    post.mockRejectedValue(refused(409, { error: 'It would break Delivery, so nothing changed' }))
    const told = await open()
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('It would break Delivery, so nothing changed')
    expect(told.onChange).not.toHaveBeenCalled()
  })
})
