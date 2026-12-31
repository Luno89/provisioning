import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../../api/client'
import { Button } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import Markdown from '../../../../shared/components/Markdown'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { State } from '../../../../shared/components/State'
import { DocumentBody, DocumentPanel, type DocumentAddress } from '../../../engine'
import { withArtifactAddresses } from '../../../files'
import { makeTreeProject } from '../../api/grove'
import { approvePlan, planKeys } from '../../api/plans'
import { useAloneWork } from '../../hooks/useAloneWork'
import type { WorkTree } from '../../hooks/useProjectWork'
import type { AloneResult } from '../../lib/alone-work'
import { ago } from '../../lib/home-summary'
import type { Leaf } from '../../lib/leaf-types'
import { StoryFeed } from '../Board/StoryFeed'
import LeafDetail from '../LeafDetail'
import ProjectStrip from '../Strip/ProjectStrip'

function Result({ result }: { result: AloneResult }) {
  const [open, setOpen] = useState<DocumentAddress | undefined>()
  return (
    <Card title="The result">
      <div className="text-sm text-slate-200">
        {result.main && <DocumentBody file={result.main} />}
        {!result.main && result.findings && <Markdown>{withArtifactAddresses(result.findings)}</Markdown>}
        {!result.main && !result.findings && result.others.length === 0 && <p className="text-slate-400">It was finished without writing anything down.</p>}
      </div>
      {result.others.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-400">
          Also written
          {result.others.map((file) => <Button key={`${file.at}/${file.path}`} small onClick={() => setOpen(file)}>{file.path}</Button>)}
        </div>
      )}
      {open && <DocumentPanel file={open} onClose={() => setOpen(undefined)} />}
    </Card>
  )
}

function OneStory({ treeId, leaf, leaves }: { treeId: string; leaf: Leaf; leaves: Leaf[] }) {
  return (
    <div className="space-y-4">
      <StoryFeed treeId={treeId} leaf={leaf} startsOpen={leaf.status === 'running'} key={leaf.status === 'running' ? 'working' : 'worked'} />
      <LeafDetail leaf={leaf} all={leaves} treeId={treeId} />
    </div>
  )
}

export function AloneWork({ tree, leaves, onBoard }: {
  tree: WorkTree
  leaves: Leaf[]
  onBoard: (place: { branchId: string; leafId: string }) => void
}) {
  const client = useQueryClient()
  const { standing, result, unread } = useAloneWork(tree, leaves)
  const again = useMutation({
    mutationFn: (planId: string) => approvePlan(planId),
    onSettled: () => { void client.invalidateQueries({ queryKey: planKeys.all }) },
  })
  const becomes = useMutation({
    mutationFn: () => makeTreeProject(tree.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['trees'] })
      void client.invalidateQueries({ queryKey: ['projects'] })
    },
  })
  const only = leaves.length === 1 ? leaves[0] : undefined
  const { planId } = standing ?? {}

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4" data-testid="alone-work">
      <header className="space-y-1.5">
        <p className="whitespace-pre-wrap break-words text-base font-semibold text-slate-100" data-testid="alone-question">{tree.goal || tree.name}</p>
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {standing && <State tone={standing.tone} testId="alone-state">{standing.text}</State>}
          {tree.createdAt && <span>Asked {ago(tree.createdAt)}</span>}
          {planId && <Button small onClick={() => again.mutate(planId)} disabled={again.isPending}>Try again</Button>}
        </div>
        {again.isError && <p role="alert" className="text-xs text-rose-300">{errorMessage(again.error)}</p>}
        {standing?.state === 'nothing' && <p className="text-[13px] text-slate-400">Start a chat with Koala about it under Other chats, and it plans the work with you.</p>}
      </header>
      {unread && <ReadFailed unread={unread} />}
      {(leaves.length > 0 || standing?.state === 'waiting') && <ProjectStrip treeId={tree.id} />}
      {result && <Result result={result} />}
      {only && (standing?.state === 'done'
        ? (
          <details className="rounded-[10px] border border-[var(--bark-600)] px-4 py-3">
            <summary className="cursor-pointer text-sm text-slate-300">How it was worked</summary>
            <div className="mt-3"><OneStory treeId={tree.id} leaf={only} leaves={leaves} /></div>
          </details>
        )
        : <OneStory treeId={tree.id} leaf={only} leaves={leaves} />)}
      {leaves.length > 1 && (
        <Card title="Its stories">
          <ul className="space-y-2">
            {leaves.map((leaf) => (
              <li key={leaf.id} className="space-y-1">
                <button type="button" onClick={() => onBoard({ branchId: leaf.branchId, leafId: leaf.id })} className="cursor-pointer text-left text-sm text-slate-200 hover:text-white">{leaf.title}</button>
                {leaf.status === 'running' && <StoryFeed treeId={tree.id} leaf={leaf} startsOpen />}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="Only you see this">
        <p className="mb-3 text-[13px] text-slate-400">Make it a project to bring people in: it gets a room for everyone and its own People, and keeps its work and chats.</p>
        <Button onClick={() => becomes.mutate()} disabled={becomes.isPending}>Make this a project</Button>
        {becomes.isError && <p role="alert" className="mt-2 text-xs text-rose-300">{errorMessage(becomes.error)}</p>}
      </Card>
    </div>
  )
}

export default AloneWork
