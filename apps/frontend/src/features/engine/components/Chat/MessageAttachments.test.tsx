import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import MessageAttachments from './MessageAttachments'

describe('the files on a sent message', () => {
  it('each link to its download, from the chat\'s folder in its project or the chat\'s own files', () => {
    render(<MessageAttachments conversationId="c1" attachments={[
      { fileId: 'f1', name: 'brief.pdf', size: 2048, project: { id: 'p1', name: 'Shop' } },
      { fileId: 'f2', name: 'x.png' },
    ]} />)
    expect(screen.getByRole('link', { name: /brief\.pdf/ })).toHaveAttribute('href', expect.stringContaining('/files/projects/p1/content?path=chats%2Fc1%2Fbrief.pdf'))
    expect(screen.getByRole('link', { name: /x\.png/ })).toHaveAttribute('href', expect.stringContaining('/files/conversations/c1/content?path=x.png'))
    expect(screen.getByText('2.0 KB')).toBeInTheDocument()
  })

  it('shows a picture in place, a gif playing, from Koala\'s own files, opening whole when pressed', () => {
    render(<MessageAttachments conversationId="c1" attachments={[
      { fileId: 'f1', name: 'party.gif', type: 'image/gif', size: 2048, project: { id: 'p1', name: 'Shop' } },
      { fileId: 'f2', name: 'x.png', type: 'image/png' },
    ]} />)
    const gif = screen.getByRole('img', { name: 'party.gif' })
    expect(gif).toHaveAttribute('src', expect.stringMatching(/\/files\/projects\/p1\/content\?path=chats%2Fc1%2Fparty\.gif&inline=1$/))
    expect(screen.getByRole('link', { name: 'party.gif' })).toHaveAttribute('href', gif.getAttribute('src'))
    expect(screen.getByRole('img', { name: 'x.png' })).toHaveAttribute('src', expect.stringContaining('/files/conversations/c1/content?path=x.png&inline=1'))
  })

  it('keeps as a download what the server would not show: a drawing that can carry a script, a page, a file of no known type', () => {
    render(<MessageAttachments conversationId="c1" attachments={[
      { fileId: 'f1', name: 'logo.svg', type: 'image/svg+xml' },
      { fileId: 'f2', name: 'page.html', type: 'text/html' },
      { fileId: 'f3', name: 'x.gif' },
    ]} />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getAllByRole('link')).toHaveLength(3)
  })

  it('says a picture could not be shown when it does not load, and leaves its download', () => {
    render(<MessageAttachments conversationId="c1" attachments={[{ fileId: 'f1', name: 'party.gif', type: 'image/gif' }]} />)
    fireEvent.error(screen.getByRole('img', { name: 'party.gif' }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('could not be shown')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /party\.gif/ })).toHaveAttribute('href', expect.not.stringContaining('inline'))
  })

  it('says one from before files had ids is no longer available, with no link', () => {
    render(<MessageAttachments conversationId="c1" attachments={[{ name: 'old.png', path: 'chats/2026-10-21/100309-old.png', size: 10 }]} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByTitle('old.png: no longer available')).toHaveTextContent('no longer available')
  })

  it('links nothing where the chat is not known', () => {
    render(<MessageAttachments attachments={[{ fileId: 'f1', name: 'x.png' }]} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByTitle('x.png: cannot be opened here')).toBeInTheDocument()
  })
})
