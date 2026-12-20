import { describe, expect, it } from 'vitest'
import { launcherChoice, launcherGroups } from './launcher'
import { INSTANCE_GO_URL } from '../../instances'
import type { SharedWithYou } from '../types'

const shop = { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com', open: true as const }
const odoo = { instanceId: 'inst-ann', app: 'odoo-1', name: 'Shop Odoo', address: 'https://shop.ann.example', ownerEmail: 'ann@example.com', open: true as const }
const garden = { instanceId: 'inst-dee', projectId: 'p9', name: 'Garden', ownerEmail: 'dee@example.com', open: false as const, offlineSince: '2026-12-18T09:00:00.000Z' }

describe('the launcher', () => {
  it('groups every project and app shared with a person by whose Koala it is on, each opening straight in while that Koala answers, and each left on its own unless it comes with a project', () => {
    expect(launcherGroups({ projects: [shop, garden], apps: [odoo, { ...odoo, app: 'wp-1', name: 'Blog', address: undefined, projectId: 'p1' }] })).toEqual([
      { ownerEmail: 'ann@example.com', tiles: [
        { key: 'project:inst-ann:p1', kind: 'project', name: 'Shop', instanceId: 'inst-ann', leaves: { kind: 'project', id: 'p1' }, href: `${INSTANCE_GO_URL}?project=p1` },
        { key: 'app:inst-ann:odoo-1', kind: 'app', name: 'Shop Odoo', instanceId: 'inst-ann', leaves: { kind: 'app', id: 'odoo-1' }, href: 'https://shop.ann.example' },
        { key: 'app:inst-ann:wp-1', kind: 'app', name: 'Blog', instanceId: 'inst-ann', closed: 'This app has no address yet; it opens once its owner exposes it.' },
      ] },
      { ownerEmail: 'dee@example.com', offlineSince: '2026-12-18T09:00:00.000Z', tiles: [
        { key: 'project:inst-dee:p9', kind: 'project', name: 'Garden', instanceId: 'inst-dee', leaves: { kind: 'project', id: 'p9' }, closed: 'The owner\'s Koala is offline; it opens when it is back.' },
      ] },
    ])
  })

  it('goes straight to the one thing shared with someone who has no Koala of their own, and lists everything otherwise', () => {
    const one: SharedWithYou = { projects: [shop], apps: [] }
    expect(launcherChoice(one, { ownKoala: false })).toEqual({ go: `${INSTANCE_GO_URL}?project=p1` })
    expect(launcherChoice({ projects: [], apps: [odoo] }, { ownKoala: false })).toEqual({ go: 'https://shop.ann.example' })
    expect(launcherChoice(one, { ownKoala: true })).toEqual({ list: launcherGroups(one) })
    expect(launcherChoice({ projects: [shop], apps: [odoo] }, { ownKoala: false })).toEqual({ list: launcherGroups({ projects: [shop], apps: [odoo] }) })
    expect(launcherChoice({ projects: [garden], apps: [] }, { ownKoala: false })).toEqual({ list: launcherGroups({ projects: [garden], apps: [] }) })
    expect(launcherChoice({ projects: [], apps: [] }, { ownKoala: false })).toEqual({ list: [] })
  })
})
