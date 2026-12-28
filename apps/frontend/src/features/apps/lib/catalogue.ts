export type CatalogueGroup = 'household' | 'work' | 'models' | 'yours'

export interface CatalogueTile {
  id: string
  name: string
  about: string
  group: CatalogueGroup
}

export const CATALOGUE_GROUPS: readonly { id: CatalogueGroup; title: string }[] = [
  { id: 'household', title: 'For the household' },
  { id: 'work', title: 'For work' },
  { id: 'models', title: 'Models and what agents use' },
  { id: 'yours', title: 'Also in your catalogue' },
]

const tile = (group: CatalogueGroup, id: string, name: string, about: string): CatalogueTile => ({ id, name, about, group })

export const KNOWN_APPS: readonly CatalogueTile[] = [
  tile('household', 'immich', 'Immich', 'Photo and video backup'),
  tile('household', 'audiobookshelf', 'Audiobookshelf', 'Audiobooks and podcasts'),
  tile('household', 'jellyfin', 'Jellyfin', 'Films and series'),
  tile('household', 'plex', 'Plex', 'Films and series'),
  tile('household', 'navidrome', 'Navidrome', 'Your music'),
  tile('household', 'kavita', 'Kavita', 'Books and comics'),
  tile('household', 'nextcloud', 'Nextcloud', 'Files, calendar, contacts'),
  tile('household', 'homeassistant', 'Home Assistant', 'Your home\'s devices'),
  tile('household', 'palworld', 'Palworld', 'A game server for you and your friends'),
  tile('work', 'odoo', 'Odoo', 'ERP: sales, stock, invoices'),
  tile('work', 'wordpress', 'WordPress', 'A website'),
  tile('work', 'papra', 'Papra', 'Documents'),
  tile('work', 'prometheus', 'Prometheus', 'A monitoring stack'),
  tile('work', 'traefik', 'Traefik', 'An ingress router'),
  tile('models', 'vllm', 'vLLM', 'A model server'),
  tile('models', 'tabbyapi', 'TabbyAPI', 'A model server for EXL2 and EXL3 models'),
  tile('models', 'radiance', 'Radiance', 'A model server for AMD GPUs'),
  tile('models', 'openwebui', 'Open WebUI', 'A chat page for your models'),
  tile('models', 'hermes', 'Hermes Agent', 'An AI agent with its own dashboard'),
  tile('models', 'searxng', 'SearXNG', 'Web search for your agents'),
  tile('models', 'crawl4ai', 'Crawl4AI', 'Page fetching for your agents'),
]

const known = new Map(KNOWN_APPS.map((app) => [app.id, app]))

export interface Offered { id: string; label?: string; deploysFromSpec?: boolean }

export function appName(appType: string | undefined, offered: readonly Offered[] = []): string {
  const id = appType || 'odoo'
  return known.get(id)?.name ?? offered.find((entry) => entry.id === id)?.label ?? id
}

export function catalogueTiles(offered: readonly Offered[]): CatalogueTile[] {
  const yours = offered
    .filter((entry) => entry.deploysFromSpec && !known.has(entry.id))
    .map((entry) => tile('yours', entry.id, entry.label ?? entry.id, 'From your catalogue'))
  return [...KNOWN_APPS, ...yours]
}

export function tileOf(appType: string, offered: readonly Offered[]): CatalogueTile | undefined {
  return catalogueTiles(offered).find((entry) => entry.id === appType)
}
