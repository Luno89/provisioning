import { useId } from 'react'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { unreadOf } from '../../../shared/lib/unread'
import { useAppCatalogue } from '../api/deployments'
import { newAppHash } from '../lib/app-address'
import { CATALOGUE_GROUPS, catalogueTiles, type CatalogueTile } from '../lib/catalogue'

function Group({ title, tiles }: { title: string; tiles: CatalogueTile[] }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} className="mb-6">
      <h2 id={heading} className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-400">{title}</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">
        {tiles.map((tile) => (
          <a
            key={tile.id}
            href={newAppHash(tile.id)}
            className="block rounded-[10px] border border-[var(--bark-600)] bg-[var(--bark-800)] p-4 hover:border-[var(--leaf)]"
          >
            <span className="block text-sm font-semibold text-slate-100">{tile.name}</span>
            <span className="mt-1 block text-xs text-slate-400">{tile.about}</span>
          </a>
        ))}
      </div>
    </section>
  )
}

export function AppCatalogue({ onBack }: { onBack: () => void }) {
  const catalogueRead = useAppCatalogue()
  const unread = unreadOf({ 'app catalogue': catalogueRead })
  const tiles = catalogueTiles(catalogueRead.data ?? [])
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader title="Add an app" about="Choose an app. Koala asks what it needs to know, then sets it up on one of your machines." back={{ label: 'Apps', onBack }} />
      {unread && <ReadFailed unread={unread} className="mb-4" />}
      {CATALOGUE_GROUPS.map((group) => {
        const inGroup = tiles.filter((tile) => tile.group === group.id)
        return inGroup.length > 0 ? <Group key={group.id} title={group.title} tiles={inGroup} /> : null
      })}
    </div>
  )
}
