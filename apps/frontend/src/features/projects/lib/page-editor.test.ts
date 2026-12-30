import type { Component, Editor } from 'grapesjs'
import { afterEach, describe, expect, it } from 'vitest'
import { openForEditing, type OpenedPage } from './design-editing'
import { bodyOf, startPageEditor, styleOfRule } from './page-editor'

const KOALAS = `<!DOCTYPE html><html><head><style>:root{--gap:12px}.card{margin:var(--gap) auto;padding:calc(var(--gap)*2)}@media(max-width:500px){.card{padding:4px}}</style></head><body><main class="card"><h1 id="t" style="margin:var(--gap) 0;background:url('data:image/gif;base64,R0;x')">Pay by card</h1><button class="btn">Pay</button><p>Total <strong>42.00</strong> &amp; tax</p></main></body></html>`

let editor: Editor | undefined
afterEach(() => { editor?.destroy() })

const opened = (html: string): { page: OpenedPage; editor: Editor } => {
  editor?.destroy()
  const page = openForEditing(html)
  editor = startPageEditor(page, { headless: true })
  return { page, editor }
}
const the = (tag: string, within: Component): Component => within.components().models.map((held) => (held.get('tagName') === tag ? held : the(tag, held))).find(Boolean)!

describe('a page Koala wrote, in the editor', () => {
  it('comes back as it went in when nothing was changed', () => {
    const first = opened(KOALAS)
    expect(first.page.saved(bodyOf(first.editor))).toBe(KOALAS.replace(/;x'\)"/, ';x\');"'))
  })

  it('is loaded, changed, saved and loaded again with the change on that one block and everything else kept', () => {
    const first = opened(KOALAS)
    the('button', first.editor.getWrapper()!).addStyle({ color: '#cc0000', padding: '20px' })
    const saved = first.page.saved(bodyOf(first.editor))
    expect(saved).toContain('<button class="btn" style="color:#cc0000;padding:20px;">Pay</button>')
    expect(saved).toContain('.card{margin:var(--gap) auto;padding:calc(var(--gap)*2)}@media(max-width:500px){.card{padding:4px}}')
    expect(saved).toContain('margin:var(--gap) 0;background:url(\'data:image/gif;base64,R0;x\')')

    const again = opened(saved)
    expect(the('button', again.editor.getWrapper()!).getStyle()).toMatchObject({ color: '#cc0000', padding: '20px' })
    expect(again.page.saved(bodyOf(again.editor))).toBe(saved)
  })

  it('calls no other address, with no telemetry, no icons and nothing stored, and leaves the browser\'s warning to the viewer', () => {
    const { telemetry, cssIcons, storageManager, noticeOnUnload } = opened(KOALAS).editor.getConfig()
    expect([telemetry, cssIcons, storageManager, noticeOnUnload]).toEqual([false, '', false, false])
  })
})

describe('the styles written on a block', () => {
  it('are read whole, with a semicolon in quotes or brackets left where it is', () => {
    expect(styleOfRule('.x { margin:var(--gap) 0; background: url(data:a;b) ; content:"a;\\";b" }')).toEqual({ margin: 'var(--gap) 0', background: 'url(data:a;b)', content: '"a;\\";b"' })
    expect(styleOfRule('.x{}')).toEqual({})
  })
})
