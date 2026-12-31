import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Component, Editor } from 'grapesjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PageEditor from './PageEditor'
import type * as editing from '../../lib/page-editor'

const held = vi.hoisted(() => ({ editor: undefined as Editor | undefined }))

vi.mock('../../lib/page-editor', async (orig) => {
  const real = await orig<typeof editing>()
  return {
    ...real,
    startPageEditor: (page: Parameters<typeof editing.startPageEditor>[0]) => {
      held.editor = real.startPageEditor(page, { headless: true })
      const model = held.editor.getModel()
      model.set('ready', true)
      model.loadTriggered = true
      held.editor.UndoManager.clear()
      return held.editor
    },
  }
})

const PAGE = '<!DOCTYPE html><html><head></head><body><main><p>One</p><p>Two</p></main></body></html>'
const onChange = vi.fn()
const main = (): Component => held.editor!.getWrapper()!.components().at(0)
const pick = (block: Component) => { act(() => { held.editor!.select(block) }) }

beforeEach(() => {
  onChange.mockReset()
  render(<PageEditor html={PAGE} width="100%" onChange={onChange} />)
})

describe('changing a page by hand', () => {
  it('says how until something is picked, then offers its colours, its spacing and its place', () => {
    expect(screen.getByText('Drag a block to move it, double-click text to change it, click anything to change its colours and spacing.')).toBeInTheDocument()
    pick(main().components().at(0))
    expect(screen.getByRole('group', { name: /^Selected: / })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move up' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Select what holds it' }))
    expect(held.editor!.getSelected()).toBe(main())
    expect(screen.getByRole('button', { name: 'Select what holds it' })).toBeDisabled()
  })

  it('writes a colour and a space on the one block picked, and hands back the page with it', async () => {
    pick(main().components().at(1))
    fireEvent.change(screen.getByLabelText(/^Text colour/), { target: { value: '#cc0000' } })
    fireEvent.change(screen.getByLabelText(/^Space inside it/), { target: { value: '12' } })
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('<!DOCTYPE html><html><head></head><body><main><p>One</p><p style="color:#cc0000;padding:12px;">Two</p></main></body></html>'))
  })

  it('moves a block, and hands back the page it was given once that is undone', async () => {
    pick(main().components().at(1))
    fireEvent.click(screen.getByRole('button', { name: 'Move up' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith('<!DOCTYPE html><html><head></head><body><main><p>Two</p><p>One</p></main></body></html>'))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(PAGE))
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toContain('<p>Two</p><p>One</p>'))
  })

  it('moves a block down, until it is the last', async () => {
    act(() => { main().components().add('<p>Three</p>') })
    pick(main().components().at(0))
    fireEvent.click(screen.getByRole('button', { name: 'Move down' }))
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toContain('<p>Two</p><p>One</p><p>Three</p>'))
    fireEvent.click(screen.getByRole('button', { name: 'Move down' }))
    await waitFor(() => expect(onChange.mock.lastCall?.[0]).toContain('<p>Two</p><p>Three</p><p>One</p>'))
    expect(screen.getByRole('button', { name: 'Move down' })).toBeDisabled()
  })
})
