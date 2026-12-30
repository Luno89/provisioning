import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { ChatHeader } from './ChatHeader'

const conversations = [{ id: 'a', title: 'First' }, { id: 'b', title: 'Second' }]

describe('the chat header', () => {
  it('lets you switch conversations when it is given somewhere to switch to', () => {
    const onSelectConversation = vi.fn()
    render(<ChatHeader conversations={conversations as never} activeConversation={conversations[0] as never} selectedConvId="a" onSelectConversation={onSelectConversation} />)
    fireEvent.click(screen.getByRole('button', { name: 'First' }))
    fireEvent.click(screen.getByRole('button', { name: /Second/ }))
    expect(onSelectConversation).toHaveBeenCalledWith('b')
  })

  it('offers no switching and no new chat in a channel, which is one conversation', () => {
    render(<ChatHeader conversations={conversations as never} activeConversation={conversations[0] as never} selectedConvId="a" />)
    expect(screen.queryByRole('button', { name: 'First' })).not.toBeInTheDocument()
    expect(screen.queryByText('New Chat')).not.toBeInTheDocument()
  })

  it('heads the Chat page with its name and what it is for, History and New chat beside them, and neither a second time below', () => {
    const onToggleHistory = vi.fn()
    const onNewChat = vi.fn()
    render(<ChatHeader page={{ title: 'Chat', about: 'You and Koala, for what is not about one project.' }} conversations={conversations as never} activeConversation={conversations[0] as never} selectedConvId="a" onSelectConversation={vi.fn()} onToggleHistory={onToggleHistory} onNewChat={onNewChat} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Chat' })).toBeInTheDocument()
    expect(screen.getByText('You and Koala, for what is not about one project.')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'History' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'New chat' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Toggle history' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(onToggleHistory).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(onNewChat).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'First' })).toBeInTheDocument()
  })

  it('cannot start a second chat while one is being made', () => {
    render(<ChatHeader page={{ title: 'Chat', about: 'x' }} onToggleHistory={vi.fn()} onNewChat={vi.fn()} isCreatingChat />)
    expect(screen.getByRole('button', { name: 'New chat' })).toBeDisabled()
  })
})
