import { describe, expect, it } from 'vitest'
import { lockedPage } from './locked-page'

const locked = (html: string): Document => new DOMParser().parseFromString(lockedPage(html), 'text/html')

describe('a page Koala drew, locked before anyone looks at it', () => {
  it('keeps what it looks like: its words, its styles and the pictures it carries itself', () => {
    const page = locked('<html><head><title>Orders</title><style>h1{color:green}</style></head><body><h1 style="margin:0">Orders</h1><img src="data:image/png;base64,AA==" alt="logo"></body></html>')
    expect(page.querySelector('style')?.textContent).toBe('h1{color:green}')
    expect(page.querySelector('h1')?.getAttribute('style')).toBe('margin:0')
    expect(page.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AA==')
  })

  it('says first of all that nothing is fetched, sent or run from it', () => {
    const first = locked('<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><style>a{}</style></head><body>x</body></html>').head.firstElementChild
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
    expect(first?.getAttribute('content')).toBe('default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'')
  })

  it('takes out what runs, what frames another page, and what sends the page elsewhere', () => {
    const page = locked('<html><head><base href="https://koala.test/"><link rel="stylesheet" href="/x.css"><meta http-equiv="refresh" content="0;url=/api"><script>alert(1)</script></head><body><iframe src="/"></iframe><object data="/"></object><embed src="/"><svg><a href="/"><set attributeName="href" to="/api"/></a></svg><p>left</p></body></html>')
    expect(page.querySelectorAll('base, link, script, iframe, object, embed, set')).toHaveLength(0)
    expect(page.querySelectorAll('meta')).toHaveLength(1)
    expect(page.querySelector('p')?.textContent).toBe('left')
  })

  it('leaves no address and no handler on anything a person can press', () => {
    const page = locked('<body><a href="https://koala.test/api" target="_top" ping="/p">Orders</a><form action="/api/auth"><button formaction="/api" onclick="go()">Go</button></form><img src="/api/auth/me" srcset="/a 2x" onerror="go()"><svg><a xlink:href="/api"><text>x</text></a></svg></body>')
    expect(page.body.innerHTML).not.toMatch(/koala|\/api|\/p"|\/a |go\(\)/)
    expect(page.querySelector('a')?.textContent).toBe('Orders')
  })
})
