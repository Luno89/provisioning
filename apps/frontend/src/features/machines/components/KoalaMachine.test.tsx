import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Queried } from '../../../test/queried'
import { saysItCouldNotRead } from '../../../test/read-failed'
import * as infrastructureApi from '../../infrastructure/api/infrastructure'
import type { InfrastructureOverview } from '../../infrastructure/api/infrastructure'
import { KoalaMachine } from './KoalaMachine'

vi.mock('../../infrastructure/api/infrastructure', async (orig) => (await import('../../../test/mocked-module')).withMocked(orig<typeof infrastructureApi>, 'getInfrastructure'))

const getInfrastructure = vi.mocked(infrastructureApi.getInfrastructure)

const overview = (clusters: Array<{ id: string; name: string; own: boolean }>) => ({ monitoring: { clusters } }) as unknown as InfrastructureOverview

const show = () => render(<Queried><KoalaMachine /></Queried>)

describe('where this Koala runs', () => {
  it('names the machine whose cluster holds it, and opens that machine', async () => {
    getInfrastructure.mockResolvedValue(overview([{ id: 'c-edge', name: 'edge', own: false }, { id: 'c-study', name: 'study-pc', own: true }]))
    show()
    expect(await screen.findByText('study-pc')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open study-pc' })).toHaveAttribute('href', '#/machines/c-study')
  })

  it('says so when no machine it can see holds it, and offers nothing to open', async () => {
    getInfrastructure.mockResolvedValue(overview([{ id: 'c-edge', name: 'edge', own: false }]))
    show()
    expect(await screen.findByText('None of the machines Koala can see says it holds this Koala.')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('says it could not read where rather than that it runs nowhere', async () => {
    getInfrastructure.mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue(overview([{ id: 'c-study', name: 'study-pc', own: true }]))
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/None of the machines/)).toBeNull()
    await saysItCouldNotRead('clusters and what runs', 'Request failed with status code 502', () => screen.findByText('study-pc'))
  })
})
