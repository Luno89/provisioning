import { describe, expect, it } from 'vitest'
import { CATALOGUE_GROUPS, KNOWN_APPS, appName, catalogueTiles, tileOf } from './catalogue'

describe('the catalogue', () => {
  it('names every app Koala sets up, each once, in one of three groups', () => {
    expect(new Set(KNOWN_APPS.map((app) => app.id)).size).toBe(KNOWN_APPS.length)
    expect(KNOWN_APPS.map((app) => app.id).sort()).toEqual([
      'audiobookshelf', 'crawl4ai', 'hermes', 'homeassistant', 'immich', 'jellyfin', 'kavita', 'navidrome', 'nextcloud', 'odoo', 'openwebui',
      'palworld', 'papra', 'plex', 'prometheus', 'radiance', 'searxng', 'tabbyapi', 'traefik', 'vllm', 'wordpress',
    ])
    expect([...new Set(KNOWN_APPS.map((app) => app.group))]).toEqual(['household', 'work', 'models'])
    expect(CATALOGUE_GROUPS.map((group) => group.title)).toEqual(['For the household', 'For work', 'Models and what agents use', 'Also in your catalogue'])
  })

  it('adds an app only the person\'s own catalogue describes, under its own heading and by its label', () => {
    const tiles = catalogueTiles([{ id: 'odoo', deploysFromSpec: false }, { id: 'gitea-mirror', label: 'Gitea mirror', deploysFromSpec: true }, { id: 'bare', deploysFromSpec: true }])
    expect(tiles.filter((entry) => entry.group === 'yours')).toEqual([
      { id: 'gitea-mirror', name: 'Gitea mirror', about: 'From your catalogue', group: 'yours' },
      { id: 'bare', name: 'bare', about: 'From your catalogue', group: 'yours' },
    ])
    expect(tiles.filter((entry) => entry.id === 'odoo')).toHaveLength(1)
  })

  it('never lists a catalogue entry Koala cannot set up from its description', () => {
    expect(catalogueTiles([{ id: 'legacy', label: 'Legacy', deploysFromSpec: false }]).some((entry) => entry.id === 'legacy')).toBe(false)
  })

  it('finds one app\'s tile, or none for an app nothing describes', () => {
    expect(tileOf('immich', [])?.name).toBe('Immich')
    expect(tileOf('gitea-mirror', [{ id: 'gitea-mirror', label: 'Gitea mirror', deploysFromSpec: true }])?.group).toBe('yours')
    expect(tileOf('nothing', [])).toBeUndefined()
  })
})

describe('what an app is called', () => {
  it('is its name, the label its catalogue entry gives, or failing both the type itself', () => {
    expect(appName('audiobookshelf')).toBe('Audiobookshelf')
    expect(appName('gitea-mirror', [{ id: 'gitea-mirror', label: 'Gitea mirror' }])).toBe('Gitea mirror')
    expect(appName('unheard-of')).toBe('unheard-of')
  })

  it('is Odoo for an app from before apps recorded their type', () => {
    expect(appName(undefined)).toBe('Odoo')
    expect(appName('')).toBe('Odoo')
  })
})
