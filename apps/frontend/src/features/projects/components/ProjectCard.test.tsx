import { render, screen, fireEvent } from '@testing-library/react'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { ProjectCard } from './ProjectCard.js'
import type { ProjectRow } from '../shared.js'
import { useShellStore } from '../../platform'
vi.mock('./Strip/ProjectPulse.js', () => ({ ProjectPulse: ({ treeId, projectId }: { treeId?: string; projectId?: string }) => <span data-testid="project-pulse">{treeId ?? ''}{projectId ?? ''}</span> }))

describe('ProjectCard', () => {
  beforeEach(() => {
    useShellStore.getState().setUser({ id: 'ann', email: 'ann@example.com', permissions: { use: true } })
  })

  it('shows its status badge and what is going on, and its repository only when it is named differently', () => {
    const row: ProjectRow = {
      id: 't1', name: 'Delivery Labels',
      tree: { id: 't1', name: 'Delivery Labels', branchCount: 2 },
      project: { id: 'p1', name: 'Delivery Labels', giteaOwner: 'acme', giteaRepo: 'delivery-labels', status: 'running' },
    }
    const { unmount } = render(<ProjectCard row={row} onOpen={vi.fn()} />)
    expect(screen.getByText('Delivery Labels')).toBeInTheDocument()
    expect(screen.queryByText('delivery-labels')).toBeNull()
    expect(screen.getByText('Running')).toBeInTheDocument()
    expect(screen.getByTestId('project-pulse')).toHaveTextContent('t1p1')
    unmount()

    render(<ProjectCard row={{ ...row, project: { ...row.project!, giteaRepo: 'shop-site' } }} onOpen={vi.fn()} />)
    expect(screen.getByText('shop-site')).toHaveAttribute('title', 'acme/shop-site')
  })

  it('says nothing of the builds of a project whose builds the person may not see, rather than that there are none', () => {
    const row: ProjectRow = { id: 'p1', name: 'shop', project: { id: 'p1', name: 'shop', giteaOwner: 'acme', giteaRepo: 'shop', can: ['see', 'message'] } }
    render(<ProjectCard row={row} onOpen={vi.fn()} />)
    expect(screen.getByText('shop')).toBeInTheDocument()
    expect(screen.queryByText('No build yet')).toBeNull()
  })

  it('marks a tree with no linked project as having no repository', () => {
    const row: ProjectRow = { id: 't1', name: 'widget', tree: { id: 't1', name: 'widget', branchCount: 0 } }
    render(<ProjectCard row={row} onOpen={vi.fn()} />)

    expect(screen.getByText('no repository yet')).toBeInTheDocument()
    expect(screen.queryByText('acme/widget')).not.toBeInTheDocument()
  })

  it('marks a project with no tree as having no conversation', () => {
    const row: ProjectRow = { id: 'p1', name: 'widget', project: { id: 'p1', name: 'widget', giteaOwner: 'acme', giteaRepo: 'widget' } }
    render(<ProjectCard row={row} onOpen={vi.fn()} />)

    expect(screen.getByText('no conversation yet')).toBeInTheDocument()
    expect(screen.queryByText(/conversations/)).not.toBeInTheDocument()
  })

  it('calls onOpen when clicked', () => {
    const onOpen = vi.fn()
    const row: ProjectRow = { id: 't1', name: 'widget', tree: { id: 't1', name: 'widget' } }
    render(<ProjectCard row={row} onOpen={onOpen} />)

    fireEvent.click(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalled()
  })

  it('says on which machine a folder project\'s files are kept, and claims nothing of where its work runs or of approvals', () => {
    const row: ProjectRow = {
      id: 'p1', name: 'demo',
      project: {
        id: 'p1', name: 'demo',
        executionTarget: { kind: 'local-device', deviceId: 'dev-1', path: 'notes' },
      },
    }
    render(<ProjectCard row={row} onOpen={vi.fn()} localAgents={[{ id: 'dev-1', name: 'My Laptop' }]} />)

    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === 'Files on My Laptop · notes')).toHaveAttribute('title', 'This project\'s files are kept in a folder on this machine')
    expect(screen.queryByText(/Local machine|approval required/)).toBeNull()
    expect(screen.queryByTitle(/work runs/)).toBeNull()
  })
})
