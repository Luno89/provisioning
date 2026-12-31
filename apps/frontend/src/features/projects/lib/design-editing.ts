import { lockedPage, PAGE_POLICY } from './locked-page'

const NUMBER = 'data-koala-at'

const parsed = (html: string): Document => new DOMParser().parseFromString(html, 'text/html')
const attributesOf = (element: Element): [string, string][] => Array.from(element.attributes, ({ name, value }) => [name, value])

export interface OpenedPage {
  body: string
  dress: (frame: Document) => void
  saved: (body: string) => string
}

export function openForEditing(html: string): OpenedPage {
  const original = parsed(html)
  const elements = Array.from(original.body.querySelectorAll('*'))
  elements.forEach((element, at) => { element.setAttribute(NUMBER, String(at)) })
  const locked = parsed(lockedPage(original.documentElement.outerHTML))
  const styles = Array.from(locked.querySelectorAll('style'), (style) => style.outerHTML).join('\n')
  locked.body.querySelectorAll('style').forEach((style) => { style.remove() })
  const withheld = new Map<string, [string, string][]>()
  locked.body.querySelectorAll('*').forEach((element) => {
    for (const [name] of attributesOf(element)) if (name.startsWith('data-gjs')) element.removeAttribute(name)
    const number = element.getAttribute(NUMBER)!
    withheld.set(number, attributesOf(elements[Number(number)]!).filter(([name]) => !element.hasAttribute(name)))
  })
  const pictureless = new Set(elements.filter((element) => element.matches('img:not([src])')).map((element) => element.getAttribute(NUMBER)!))

  return {
    body: locked.body.innerHTML,
    dress: (frame) => {
      const policy = frame.createElement('meta')
      policy.httpEquiv = 'Content-Security-Policy'
      policy.content = PAGE_POLICY
      frame.head.append(policy)
      frame.head.insertAdjacentHTML('beforeend', styles)
      for (const [name, value] of attributesOf(locked.documentElement)) frame.documentElement.setAttribute(name, value)
      for (const [name, value] of attributesOf(locked.body)) frame.body.setAttribute(name, value)
    },
    saved: (body) => {
      const page = parsed(html)
      page.body.querySelectorAll('style').forEach((style) => { page.head.append(style) })
      page.body.innerHTML = body
      page.body.querySelectorAll(`[${NUMBER}]`).forEach((element) => {
        const number = element.getAttribute(NUMBER)!
        for (const [name, value] of withheld.get(number) ?? []) element.setAttribute(name, value)
        if (pictureless.has(number)) element.removeAttribute('src')
        element.removeAttribute(NUMBER)
      })
      return `<!DOCTYPE html>${page.documentElement.outerHTML}`
    },
  }
}
