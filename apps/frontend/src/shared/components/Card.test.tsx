import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { Card } from './Card'
import { Row, Rows } from './Rows'
import { Button } from './Button'

describe('a card', () => {
  it('holds what it is given, and is named by its title', () => {
    render(<Card title="Running now"><p>Two builds</p></Card>)
    const card = screen.getByRole('region', { name: 'Running now' })
    expect(within(card).getByRole('heading', { level: 2, name: 'Running now' })).toBeInTheDocument()
    expect(within(card).getByText('Two builds')).toBeInTheDocument()
  })

  it('puts what leads on from it beside its title, and keeps it out of the title', () => {
    render(<Card title="Running now · 2" action={<a href="#/activity">Everything that ran</a>}><p>Two builds</p></Card>)
    const card = screen.getByRole('region', { name: 'Running now · 2' })
    expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent(/^Running now · 2$/)
    expect(within(card).getByRole('link', { name: 'Everything that ran' })).toHaveAttribute('href', '#/activity')
  })

  it('has no heading and claims no name when it has no title', () => {
    render(<Card><p>Plain</p></Card>)
    expect(screen.getByText('Plain')).toBeInTheDocument()
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('is amber when it holds something that needs the person', () => {
    render(<><Card title="Needs you" needs><p>Allow a command</p></Card><Card title="Calm"><p>Nothing</p></Card></>)
    expect(screen.getByRole('region', { name: 'Needs you' }).className).toContain('border-amber-900')
    expect(screen.getByRole('region', { name: 'Calm' }).className).not.toContain('border-amber-900')
  })
})

describe('a list of rows', () => {
  it('lists each thing with what is said of it and what can be done to it', () => {
    render(
      <Rows label="Machines">
        <Row title="study-pc" detail="2 apps"><Button small onClick={() => undefined}>Open</Button></Row>
        <Row title="attic-server" />
      </Rows>,
    )
    const rows = within(screen.getByRole('list', { name: 'Machines' })).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]!).getByText('study-pc')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('2 apps')).toBeInTheDocument()
    expect(within(rows[0]!).getByRole('button', { name: 'Open' })).toBeInTheDocument()
    expect(within(rows[1]!).getByText('attic-server')).toBeInTheDocument()
    expect(within(rows[1]!).queryByRole('button')).toBeNull()
  })

  it('shows what leads a row before its title', () => {
    render(<Rows label="People"><Row lead={<span>D</span>} title="dana@example.com" /></Rows>)
    const row = screen.getByRole('listitem')
    expect(within(row).getByText('D').compareDocumentPosition(within(row).getByText('dana@example.com')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
