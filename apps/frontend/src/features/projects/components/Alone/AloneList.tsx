import { useQuery } from '@tanstack/react-query'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { State } from '../../../../shared/components/State'
import { unreadOf } from '../../../../shared/lib/unread'
import { groveKeys, listBranches, listLeaves } from '../../api/grove'
import { useAloneWork } from '../../hooks/useAloneWork'
import { WITHOUT_A_PROJECT, type AloneResult } from '../../lib/alone-work'
import { ago, scopeToTree } from '../../lib/home-summary'
import type { Leaf } from '../../lib/leaf-types'
import type { ProjectListTree } from '../../shared'

const heading = (findings: string): string => findings.trim().split('\n')[0]!.replace(/^#+\s*/, '')

const resultSaid = (result: AloneResult): string | undefined => result.main?.path ?? (result.findings ? heading(result.findings) : result.others[0]?.path)

function AloneRow({ tree, leaves, read, onOpen }: { tree: ProjectListTree; leaves: Leaf[]; read: boolean; onOpen: () => void }) {
  const { standing, result, unread } = useAloneWork(tree, leaves)
  const said = result && resultSaid(result)
  const line = [tree.createdAt ? `Asked ${ago(tree.createdAt)}` : undefined, said ? `Result: ${said}` : undefined].filter(Boolean).join(' · ')
  return (
    <>
      <button type="button" onClick={onOpen} className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-[var(--bark-800)] bg-[var(--bark-900)]/40 p-4 text-left transition-colors hover:border-[var(--bark-700)]">
        <span className="min-w-0 flex-1">
          <h4 className="truncate text-sm font-semibold text-slate-100">{tree.name}</h4>
          {line && <span className="mt-1 block truncate text-xs text-slate-400">{line}</span>}
        </span>
        {read && standing && <State tone={standing.tone}>{standing.text}</State>}
      </button>
      {unread && <ReadFailed unread={unread} />}
    </>
  )
}

export function AloneList({ trees, onOpen }: { trees: readonly ProjectListTree[]; onOpen: (treeId: string) => void }) {
  const branches = useQuery({ queryKey: groveKeys.branches(), queryFn: listBranches })
  const leaves = useQuery({ queryKey: groveKeys.leaves(), queryFn: listLeaves })
  const unread = unreadOf({ epics: branches, stories: leaves })
  const newestFirst = [...trees].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
  return (
    <section className="space-y-3" aria-label={WITHOUT_A_PROJECT}>
      <h3 className="text-sm font-semibold text-slate-200">{WITHOUT_A_PROJECT}</h3>
      <p className="text-xs text-slate-400">What you asked Koala for yourself. Only you see it; any of it can be made a project.</p>
      {unread && <ReadFailed unread={unread} />}
      {newestFirst.map((tree) => (
        <AloneRow
          key={tree.id}
          tree={tree}
          leaves={scopeToTree(tree.id, branches.data ?? [], leaves.data ?? []).leaves}
          read={Boolean(branches.data && leaves.data)}
          onOpen={() => onOpen(tree.id)}
        />
      ))}
    </section>
  )
}

export default AloneList
