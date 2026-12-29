import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DesignCard } from './DesignCard'
import * as designsApi from '../../api/designs'
import type { ProjectDesign } from '../../api/designs'
import { saysItCouldNotRead } from '../../../../test/read-failed'

vi.mock('../../api/designs', async (orig) => ({ ...(await orig<typeof designsApi>()), getDesignPages: vi.fn(), approveDesign: vi.fn(async () => undefined), takeDesignBack: vi.fn(async () => undefined) }))

const at = '2026-12-28T09:33:00Z'
const portal: ProjectDesign = {
  id: 'd1', title: 'Portal colours', conversationId: 'c1', room: 'c1', roomTitle: 'Portal talk', stands: 'waiting', createdAt: at, updatedAt: at,
  story: { id: 'l1', title: 'Customer portal', status: 'pending' },
  options: [
    { id: 'o1', name: 'Green header', versions: [{ number: 1, by: 'Koala', at, pages: ['Sign in', 'Orders'] }, { number: 2, by: 'Koala', at, pages: ['Sign in', 'Orders'] }] },
    { id: 'o2', name: 'White header', versions: [{ number: 1, by: 'Koala', at, pages: ['Sign in'] }] },
  ],
}
const approved: ProjectDesign = { ...portal, stands: 'approved', approval: { optionId: 'o2', version: 1, by: 'bo@example.com', at, canTakeBack: false } }

const onAsk = vi.fn()
const show = (design: ProjectDesign, given: { approves?: boolean; asks?: boolean } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <DesignCard projectId="p1" design={design} approves={given.approves ?? true} onAsk={given.asks === false ? undefined : onAsk} />
  </QueryClientProvider>,
)
const frame = () => screen.getByTitle(/in a locked frame/)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(designsApi.getDesignPages).mockResolvedValue([{ name: 'Sign in', html: '<h1>Sign in here</h1><script>1</script>' }, { name: 'Orders', html: '<h1>Your orders</h1>' }])
})

describe('a design Koala showed, on its card in the talk', () => {
  it('names its story and options, and approves the newest version of the one picked', async () => {
    show(portal)
    const card = within(screen.getByTestId('design-card'))
    expect(card.getByText('Portal colours')).toBeInTheDocument()
    expect(card.getByText(/for “Customer portal”/)).toBeInTheDocument()
    expect(card.getByRole('button', { name: 'Approve this design' })).toBeDisabled()
    fireEvent.click(card.getByRole('radio', { name: 'Green header, version 2' }))
    fireEvent.click(card.getByRole('button', { name: 'Approve this design' }))
    await waitFor(() => expect(designsApi.approveDesign).toHaveBeenCalledWith('p1', 'd1', { optionId: 'o1', version: 2 }))
  })

  it('needs no picking when there is one option', async () => {
    show({ ...portal, options: portal.options.slice(1) })
    expect(screen.queryByRole('radio')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Approve this design' }))
    await waitFor(() => expect(designsApi.approveDesign).toHaveBeenCalledWith('p1', 'd1', { optionId: 'o2', version: 1 }))
  })

  it('says why the server refused an approval', async () => {
    vi.mocked(designsApi.approveDesign).mockRejectedValueOnce(Object.assign(new Error('409'), { response: { status: 409, data: { error: '“Customer portal” was cancelled, so nothing would be built to this design.' } } }))
    show({ ...portal, options: portal.options.slice(1) })
    fireEvent.click(screen.getByRole('button', { name: 'Approve this design' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('“Customer portal” was cancelled, so nothing would be built to this design.')
  })

  it('tells someone whose role cannot approve so, and still lets them open it and ask for a change', () => {
    show(portal, { approves: false })
    expect(screen.getByText('Your role on this project can comment on designs, not approve them.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve this design' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Green header' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask for a change' })).toBeInTheDocument()
  })

  it('sends Koala the change asked for, naming the design, and offers it to nobody who may not ask Koala', () => {
    const { unmount } = show(portal)
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a change' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change?' }), { target: { value: ' a darker green ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask Koala' }))
    expect(onAsk).toHaveBeenCalledWith('Change the design “Portal colours” (design d1): a darker green')
    expect(screen.queryByRole('textbox')).toBeNull()
    unmount()
    show(portal, { asks: false })
    expect(screen.queryByRole('button', { name: 'Ask for a change' })).toBeNull()
  })

  it('says who approved which option and what follows, and takes it back only for whom the server lets', async () => {
    const { unmount } = show(approved)
    expect(screen.getByTestId('design-approved')).toHaveTextContent(/^White header, approved by bo@example\.com · .*2026.* · this is the story’s design nowThe finished page is checked against it\.$/)
    expect(screen.queryByRole('button', { name: 'Take the approval back' })).toBeNull()
    unmount()
    show({ ...approved, approval: { ...approved.approval!, canTakeBack: true } })
    fireEvent.click(screen.getByRole('button', { name: 'Take the approval back' }))
    await waitFor(() => expect(designsApi.takeDesignBack).toHaveBeenCalledWith('p1', 'd1'))
  })

  it('says a design whose story is over is set aside, and offers no approval', () => {
    show({ ...portal, stands: 'set-aside' })
    expect(screen.getByText('Its story is over, so nothing is built to it')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve this design' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ask for a change' })).toBeNull()
  })
})

describe('an option opened', () => {
  const open = async (design = portal, name = 'Open Green header') => {
    show(design)
    fireEvent.click(screen.getByRole('button', { name }))
    const dialog = await screen.findByRole('dialog', { name: 'Portal colours' })
    await waitFor(() => frame())
    return within(dialog)
  }

  it('is a page in a frame that may do nothing, with its script gone, said to be so', async () => {
    const dialog = await open()
    expect(designsApi.getDesignPages).toHaveBeenCalledWith('p1', 'd1', { optionId: 'o1', version: 2 })
    expect(frame().getAttribute('sandbox')).toBe('')
    expect(frame().getAttribute('srcdoc')).toContain('Sign in here')
    expect(frame().getAttribute('srcdoc')).not.toContain('<script>')
    expect(frame().hasAttribute('src')).toBe(false)
    expect(dialog.getByText('Sample content in a locked frame: this page cannot sign in, send anything or reach your Koala.')).toBeInTheDocument()
  })

  it('is read page by page, at a desktop\'s or a phone\'s width', async () => {
    const dialog = await open()
    expect(dialog.getByText('page 1 of 2: Sign in')).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Next page' }))
    expect(dialog.getByText('page 2 of 2: Orders')).toBeInTheDocument()
    expect(frame().getAttribute('srcdoc')).toContain('Your orders')
    expect(dialog.getByRole('button', { name: 'Next page' })).toBeDisabled()
    expect(dialog.getByRole('button', { name: 'Desktop' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(dialog.getByRole('button', { name: 'Phone' }))
    expect(frame().style.width).toBe('390px')
  })

  it('shows an earlier version when it is picked, and approves the version looked at', async () => {
    const dialog = await open()
    fireEvent.change(dialog.getByRole('combobox', { name: 'Version' }), { target: { value: '1' } })
    await waitFor(() => expect(designsApi.getDesignPages).toHaveBeenLastCalledWith('p1', 'd1', { optionId: 'o1', version: 1 }))
    fireEvent.click(dialog.getByRole('button', { name: 'Approve this version' }))
    await waitFor(() => expect(designsApi.approveDesign).toHaveBeenCalledWith('p1', 'd1', { optionId: 'o1', version: 1 }))
  })

  it('goes back to the talk with its button and with Escape', async () => {
    const dialog = await open()
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open White header' }))
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says when its pages could not be read, and reads them again', async () => {
    vi.mocked(designsApi.getDesignPages).mockRejectedValueOnce(new Error('Request failed with status code 502'))
    show(portal)
    fireEvent.click(screen.getByRole('button', { name: 'Open Green header' }))
    await saysItCouldNotRead('pages of this design', 'Request failed with status code 502', () => screen.findByTitle(/in a locked frame/))
  })
})
