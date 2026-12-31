import grapesjs, { type Editor, type EditorConfig } from 'grapesjs'
import type { OpenedPage } from './design-editing'

function* declarationsIn(text: string): Generator<string> {
  let from = 0
  let depth = 0
  let quote = ''
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]!
    if (letter === '\\') at++
    else if (quote) quote = letter === quote ? '' : quote
    else if (letter === '"' || letter === '\'') quote = letter
    else if (letter === '(') depth++
    else if (letter === ')') depth--
    else if (letter === ';' && depth === 0) {
      yield text.slice(from, at)
      from = at + 1
    }
  }
  yield text.slice(from)
}

export function styleOfRule(rule: string): Record<string, string> {
  const style: Record<string, string> = {}
  for (const declaration of declarationsIn(rule.slice(rule.indexOf('{') + 1, rule.lastIndexOf('}')))) {
    const colon = declaration.indexOf(':')
    if (colon > 0) style[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim()
  }
  return style
}

const OURS = { custom: true } as const

export function startPageEditor(page: OpenedPage, where: Pick<EditorConfig, 'container' | 'headless'>): Editor {
  const editor = grapesjs.init({
    ...where,
    components: page.body,
    height: '100%',
    width: 'auto',
    telemetry: false,
    storageManager: false,
    noticeOnUnload: false,
    undoManager: { trackSelection: false },
    cssIcons: '',
    baseCss: ' ',
    protectedCss: '',
    avoidInlineStyle: false,
    forceClass: false,
    showDevices: false,
    parser: { parserCss: (rule) => [{ selectors: rule.slice(0, rule.indexOf('{')).trim(), style: styleOfRule(rule) }] },
    panels: { defaults: [] },
    blockManager: OURS,
    layerManager: OURS,
    styleManager: OURS,
    traitManager: OURS,
    selectorManager: OURS,
    assetManager: OURS,
    richTextEditor: { actions: [] },
    keymaps: { defaults: {
      undo: { keys: '⌘+z, ctrl+z', handler: 'core:undo' },
      redo: { keys: '⌘+shift+z, ctrl+shift+z', handler: 'core:redo' },
    } },
  })
  editor.getWrapper()!.set({ selectable: false, hoverable: false })
  editor.on('canvas:frame:load:body', ({ window: frame }: { window: Window }) => {
    page.dress(frame.document)
    frame.document.addEventListener('focusout', () => {
      const typing = editor.getEditing()?.getView() as { disableEditing?: () => Promise<void> } | undefined
      void typing?.disableEditing?.()
    })
  })
  editor.on('component:selected', (picked) => {
    editor.UndoManager.skip(() => { picked.set('toolbar', [{ attributes: { class: 'koala-move', title: 'Drag to move it' }, label: '✥', command: 'tlb-move' }]) })
  })
  return editor
}

export const bodyOf = (editor: Editor): string => editor.getWrapper()!.getInnerHTML()
