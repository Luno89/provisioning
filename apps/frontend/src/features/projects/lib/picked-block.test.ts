import type { Component } from 'grapesjs'
import { afterEach, describe, expect, it } from 'vitest'
import { colourOf, movedBy, pixelsOf } from './picked-block'
import { openForEditing } from './design-editing'
import { bodyOf, startPageEditor } from './page-editor'

const drawn = (style: string): Component => {
  const element = document.createElement('p')
  element.setAttribute('style', style)
  document.body.append(element)
  return { getEl: () => element } as unknown as Component
}
afterEach(() => { document.body.replaceChildren() })

describe('the block picked on a page', () => {
  it('has its colours as the picker takes them, and none where nothing is painted', () => {
    expect(colourOf(drawn('color: rgb(204, 0, 10)'), 'color')).toBe('#cc000a')
    expect(colourOf(drawn('background-color: rgba(0, 0, 0, 0)'), 'background-color')).toBeUndefined()
  })

  it('has its spacing in whole pixels, and none where the browser gives no number', () => {
    expect(pixelsOf(drawn('padding-top: 12.6px'), 'padding-top')).toBe(13)
    expect(pixelsOf(drawn('margin-top: auto'), 'margin-top')).toBeUndefined()
  })

  it('moves one place up or down among the blocks beside it', () => {
    const editor = startPageEditor(openForEditing('<p>One</p><p>Two</p><p>Three</p>'), { headless: true })
    const words = () => bodyOf(editor).match(/One|Two|Three/g)
    const two = editor.getWrapper()!.components().at(1)
    movedBy(two, 1)
    expect(words()).toEqual(['One', 'Three', 'Two'])
    movedBy(two, -1)
    movedBy(two, -1)
    expect(words()).toEqual(['Two', 'One', 'Three'])
    movedBy(two, 1)
    expect(words()).toEqual(['One', 'Two', 'Three'])
    editor.destroy()
  })
})
