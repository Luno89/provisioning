export const PAGE_POLICY ="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"
const TAKEN_OUT = 'script, iframe, frame, frameset, object, embed, link, base, meta, template, set, animate'
const SENDS = new Set(['target', 'ping', 'action', 'formaction', 'srcset', 'background', 'poster', 'data', 'srcdoc'])
const POINTS = new Set(['href', 'xlink:href'])

function leadsAway(element: Element, { name, value }: Attr): boolean {
  if (name.startsWith('on') || SENDS.has(name)) return true
  if (name === 'src') return !value.trim().toLowerCase().startsWith('data:')
  return POINTS.has(name) && (/^(a|area)$/i.test(element.tagName) || !value.trim().startsWith('#'))
}

export function lockedPage(html: string): string {
  const page = new DOMParser().parseFromString(html, 'text/html')
  page.querySelectorAll(TAKEN_OUT).forEach((element) => { element.remove() })
  page.querySelectorAll('*').forEach((element) => {
    for (const attribute of Array.from(element.attributes)) if (leadsAway(element, attribute)) element.removeAttribute(attribute.name)
  })
  const policy = page.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', PAGE_POLICY)
  page.head.prepend(policy)
  return `<!DOCTYPE html>${page.documentElement.outerHTML}`
}
