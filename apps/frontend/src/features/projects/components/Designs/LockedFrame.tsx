import { useMemo } from 'react'
import type { DesignPageShown } from '../../api/designs'
import { lockedPage } from '../../lib/locked-page'

export function LockedFrame({ page, width }: { page: DesignPageShown; width: string }) {
  const html = useMemo(() => lockedPage(page.html), [page.html])
  return <iframe sandbox="" srcDoc={html} title={`${page.name}, in a locked frame`} style={{ width }} className="h-full max-w-full shrink-0 border-0 bg-white" />
}
