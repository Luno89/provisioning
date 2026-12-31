import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CollaboratorSignIns } from './CollaboratorSignIns'
import { api } from '../../../api/client'
import { Queried } from '../../../test/queried'
import { refused } from '../../../test/refused'
import { saysItCouldNotRead } from '../../../test/read-failed'

vi.mock('../../../api/client', async (importOriginal) => (await import('../../../test/mocked-api')).mockedApi(importOriginal, 'get'))

const AT = '2026-12-29T14:03:00.000Z'
const SHOWN = new Date(AT).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const bo = { id: 'e2', person: 'bo@example.com', at: AT, address: '203.0.113.4', device: 'Firefox on Linux', app: 'Books', newBrowser: true }
const cy = { id: 'e1', person: 'cy@example.com', at: AT }

const show = () => render(<CollaboratorSignIns />, { wrapper: Queried })

describe('the sign-ins of the people this Koala is shared with, as its owner reads them', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('names who signed in, when, from which device and address, to which app, and marks a new browser and someone no longer on any project', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { signIns: [bo, { ...cy, noLongerHere: true }] } })
    show()
    const rows = await screen.findAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      `bo@example.com · ${SHOWN} · Firefox on Linux · 203.0.113.4 · Books · a new browser`,
      `cy@example.com · ${SHOWN} · device not known · address not known · no longer on any project`,
    ])
    expect(screen.getByText(/stays here for a year, also after you take the person off everything/)).toBeInTheDocument()
    expect(vi.mocked(api.get)).toHaveBeenCalledWith('/koala-people/sign-ins', { params: {} })
    expect(screen.getByText(/They are told that you see this/)).toBeInTheDocument()
  })

  it('shows older ones below when asked', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({ data: { signIns: [bo], older: 'place-1' } }).mockResolvedValueOnce({ data: { signIns: [cy] } })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2))
    expect(vi.mocked(api.get)).toHaveBeenLastCalledWith('/koala-people/sign-ins', { params: { before: 'place-1' } })
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull()
  })

  it('says nobody has signed in yet, and says why the sign-ins could not be read rather than showing none', async () => {
    vi.mocked(api.get).mockRejectedValueOnce(refused(503, { error: 'Root did not answer' })).mockResolvedValue({ data: { signIns: [] } })
    show()
    await saysItCouldNotRead('sign-ins of the people here', 'Root did not answer', () => screen.findByText('Nobody you share this Koala with has signed in yet.'))
  })
})
