import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Queried } from '../../../test/queried'
import { saysItCouldNotRead } from '../../../test/read-failed'
import * as credentialsApi from '../api/credentials'
import { DriveConnection } from './DriveConnection'

vi.mock('../api/credentials', async (orig) => (await import('../../../test/mocked-module')).withMocked(orig<typeof credentialsApi>, 'getDriveStatus'))

const getDriveStatus = vi.mocked(credentialsApi.getDriveStatus)

const show = () => render(<Queried><DriveConnection /></Queried>)

describe('Google Drive among the connections', () => {
  it('says whose Drive the backups go to, and sends the person to Files and backups to manage it', async () => {
    getDriveStatus.mockResolvedValue({ email: 'me@example.com' })
    show()
    expect(await screen.findByText('Backups · connected as me@example.com')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Manage Google Drive' })).toHaveAttribute('href', '#/settings/files')
  })

  it('says it is not connected, and that connecting it is under Files and backups', async () => {
    getDriveStatus.mockResolvedValue({})
    show()
    expect(await screen.findByText('Backups · not connected')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Connect Google Drive' })).toHaveAttribute('href', '#/settings/files')
  })

  it('says it could not read whether Google Drive is connected rather than that it is not', async () => {
    getDriveStatus.mockRejectedValueOnce(new Error('Request failed with status code 502')).mockResolvedValue({ email: 'me@example.com' })
    show()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Backups · not connected')).toBeNull()
    await saysItCouldNotRead('Google Drive connection', 'Request failed with status code 502', () => screen.findByText('Backups · connected as me@example.com'))
  })
})
