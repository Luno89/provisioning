import { describe, expect, it } from 'vitest'
import { addressesOf, appState, opensAt } from './app-state'

describe('an app\'s state, as a word and a colour', () => {
  it.each([
    ['running', 'Running', 'good'],
    ['deploying', 'Deploying', 'warn'],
    ['destroying', 'Removing', 'warn'],
    ['unhealthy', 'Not running', 'bad'],
    ['failed', 'Failed', 'bad'],
  ] as const)('says %s as %s', (status, word, tone) => {
    expect(appState(status)).toEqual({ word, tone })
  })

  it('says a state it has no word for in the server\'s own, in grey, never as running', () => {
    expect(appState('paused')).toEqual({ word: 'paused', tone: 'off' })
  })
})

describe('where Open takes someone', () => {
  it('is the app\'s own page once it runs', () => {
    expect(opensAt({ status: 'running', appType: 'odoo', url: 'http://odoo.local' })).toBe('http://odoo.local')
  })

  it('is nowhere for an app that is not running, has no address, or has no page of its own', () => {
    expect(opensAt({ status: 'deploying', appType: 'odoo', url: 'http://odoo.local' })).toBeUndefined()
    expect(opensAt({ status: 'running', appType: 'odoo' })).toBeUndefined()
    expect(opensAt({ status: 'running', appType: 'palworld', url: 'http://pal.local' })).toBeUndefined()
  })
})

describe('the addresses an app was given', () => {
  it('are its public one and the one on this computer, each with the path it opens on', () => {
    expect(addressesOf({ isExposedPublicly: true, publicExposureUrl: 'https://odoo.example.com', isExposedLocally: true, localExposureUrl: 'http://odoo.localhost', exposurePath: '/web' }))
      .toEqual({ public: 'https://odoo.example.com/web', local: 'http://odoo.localhost/web' })
  })

  it('leave out one that was taken away, and are none for an app never given one', () => {
    expect(addressesOf({ isExposedPublicly: false, publicExposureUrl: 'https://odoo.example.com', isExposedLocally: true, localExposureUrl: 'http://odoo.localhost' })).toEqual({ local: 'http://odoo.localhost' })
    expect(addressesOf({})).toEqual({})
  })
})
