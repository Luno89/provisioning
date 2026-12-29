import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import AgentsFrame from './AgentsFrame'

describe('the frame of Agents', () => {
  it('heads the page Agents, says what it is for at the top of a tab, and marks the tab the address is on', () => {
    render(<AgentsFrame pathname="/agents/mcp-servers" onOpen={vi.fn()}><p>the servers</p></AgentsFrame>)
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Agents', 'Tools', 'Procedures', 'Project types', 'Extensions'])
    expect(screen.getByRole('tab', { name: 'Tools' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('the servers')).toBeInTheDocument()
    expect(screen.queryByText(/For when you want to change how Koala works/)).toBeNull()
  })

  it('says what Agents is for where nothing is opened, and opens a tab at its address', () => {
    const onOpen = vi.fn()
    render(<AgentsFrame pathname="/agents" onOpen={onOpen}><p>the agents</p></AgentsFrame>)
    expect(screen.getByText('For when you want to change how Koala works: its agents, the tools they hold, the steps they follow, and the kinds of project they can make.')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Agents' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Project types' }))
    expect(onOpen).toHaveBeenCalledWith('/agents/project-types')
  })
})
