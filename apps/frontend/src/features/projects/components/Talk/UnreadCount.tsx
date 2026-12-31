import type { Counted } from '../../lib/counted'

export function UnreadCount({ counted, className = '' }: { counted: Counted | undefined; className?: string }) {
  if (!counted?.unread) return null
  const { unread, named } = counted
  const said = `${unread} unread${named ? `, ${named} ${named === 1 ? 'names' : 'name'} you` : ''}`
  return (
    <>
      {' '}
      <span aria-label={said} title={said} className={`shrink-0 rounded-full px-1.5 text-[10px] font-semibold text-[var(--bark-900)] ${named ? 'bg-amber-500/90' : 'bg-[var(--leaf-light)]'} ${className}`}>{unread}</span>
    </>
  )
}
