import { describe, expect, it } from 'vitest'
import { openForEditing } from './design-editing'

const PAGE = '<!DOCTYPE html><html lang="en" class="dark"><head><meta name="viewport" content="width=device-width"><title>Pay</title><style>.card{padding:calc(var(--gap)*2)}</style></head><body class="b"><main class="card"><h1>Pay by card</h1><a href="/api/auth/me" onclick="go()">Your account</a><img alt="logo" src="/logo.png"><p data-gjs-script="go()">note</p><script>go()</script></main><style>.btn{color:green}</style></body></html>'

describe('a design\'s page, opened to be changed by hand', () => {
  it('holds nothing that runs, leads away or speaks to the editor, and none of its styles among its blocks', () => {
    const { body } = openForEditing(PAGE)
    expect(body).toContain('Pay by card')
    expect(body).not.toMatch(/script|go\(\)|\/api|logo\.png|<style|data-gjs/)
  })

  it('is dressed with its own styles, whole, behind the policy that fetches nothing', () => {
    const frame = document.implementation.createHTMLDocument('')
    openForEditing(PAGE).dress(frame)
    const [policy, ...styles] = Array.from(frame.head.children).slice(-3)
    expect(policy?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
    expect(policy?.getAttribute('content')).toMatch(/^default-src 'none'/)
    expect(styles.map((style) => style.textContent)).toEqual(['.card{padding:calc(var(--gap)*2)}', '.btn{color:green}'])
    expect([frame.documentElement.className, frame.body.className]).toEqual(['dark', 'b'])
  })

  it('goes back into the page it came from, with its head, its links and its styles as they were and only the change different', () => {
    const page = openForEditing(PAGE)
    const saved = page.saved(page.body.replace('Pay by card', 'Pay now'))
    expect(saved).toBe('<!DOCTYPE html><html lang="en" class="dark"><head><meta name="viewport" content="width=device-width"><title>Pay</title><style>.card{padding:calc(var(--gap)*2)}</style><style>.btn{color:green}</style></head><body class="b"><main class="card"><h1>Pay now</h1><a href="/api/auth/me" onclick="go()">Your account</a><img alt="logo" src="/logo.png"><p data-gjs-script="go()">note</p></main></body></html>')
  })

  it('does not keep the picture the editor stands in for one that has none', () => {
    const page = openForEditing('<body><img alt="soon"></body>')
    expect(page.saved(page.body.replace('alt="soon"', 'alt="soon" src="data:image/svg+xml;base64,AA=="'))).toContain('<body><img alt="soon"></body>')
  })
})
