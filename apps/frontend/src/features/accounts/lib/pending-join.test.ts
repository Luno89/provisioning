import { beforeEach, describe, expect, it } from 'vitest'
import { forgetJoin, pendingJoin, rememberJoin } from './pending-join'

describe('an invite kept while its person signs in at root', () => {
  beforeEach(() => { forgetJoin() })

  it('is kept with the address it is for, and gone once forgotten', () => {
    expect(pendingJoin()).toBeUndefined()
    rememberJoin({ code: 'abc', email: 'bo@example.com' })
    expect(pendingJoin()).toEqual({ code: 'abc', email: 'bo@example.com' })
    forgetJoin()
    expect(pendingJoin()).toBeUndefined()
  })

  it('reads nothing kept in another shape', () => {
    window.localStorage.setItem('koala.pending-join', JSON.stringify({ code: 7 }))
    expect(pendingJoin()).toBeUndefined()
    window.localStorage.setItem('koala.pending-join', 'not json')
    expect(pendingJoin()).toBeUndefined()
  })
})
