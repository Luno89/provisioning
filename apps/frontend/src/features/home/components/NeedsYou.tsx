import type { ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import ReadFailed from '../../../shared/components/ReadFailed'
import { State, type StateTone } from '../../../shared/components/State'
import { shownTime } from '../../../shared/lib/shown-time'
import { nothingRead } from '../../../shared/lib/unread'
import { SignalRow, decideApproval, pendingApprovalKeys } from '../../engine'
import { WorkloadBadge, aboutLink, clearFailures, infrastructureKeys, waitingText } from '../../infrastructure'
import { StateBadge } from '../../monitoring'
import { ago } from '../../projects'
import { homeKeys, type HomeLine, type HomeOpens, type HomeUnread } from '../api/home'
import { useHome } from '../hooks/useHome'
import { appLogoutLine, dependencyLines, dependencyTestId, egressBehindLine, memoryKeepingLine } from '../lib/dependency-lines'
import { goSaid, hashOf } from '../lib/opens'

const line = 'flex items-center gap-3 border-t border-[var(--bark-700)] px-0.5 py-[11px] first:border-t-0 max-[760px]:flex-wrap'

interface Shown {
  testId: string
  badge: ReactNode
  title: string
  detail: ReactNode
  note?: string | undefined
  opens?: HomeOpens | undefined
  go?: string
  under?: ReactNode
  children?: ReactNode
}

function Line({ testId, badge, title, detail, note, opens, go, under, children }: Shown) {
  return (
    <li className={line} data-testid={testId}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm">{badge}<span className="font-semibold text-slate-100">{title}</span></div>
        <div className="text-[12.5px] text-slate-400">{detail}</div>
        {note && <div className="text-[11px] text-slate-500">{note}</div>}
        {under}
      </div>
      <div className="flex flex-none gap-2">
        {children}
        {opens && <ButtonLink small href={hashOf(opens)} label={go ? `${go} ${title}` : `${goSaid(opens)}: ${title}`}>{go ?? goSaid(opens)}</ButtonLink>}
      </div>
    </li>
  )
}

const said = (tone: StateTone, words: string) => <State tone={tone}>{words}</State>

function Approval({ shown, onDecided }: { shown: Extract<HomeLine, { kind: 'approval' }>; onDecided: () => void }) {
  const { approval } = shown
  const decide = useMutation({ mutationFn: (decision: 'approved' | 'denied') => decideApproval(approval.id, decision), onSuccess: onDecided })
  return (
    <Line
      testId="needs-approval"
      badge={said('warn', 'Waits for your yes')}
      title="Koala asks to run a command on your machine"
      detail={<code className="break-all font-mono">{approval.command}</code>}
      note={`asked ${ago(approval.createdAt)}`}
      under={decide.isError ? <p className="text-[11px] text-rose-300">{errorMessage(decide.error)}</p> : undefined}
    >
      <Button small look="primary" disabled={decide.isPending} onClick={() => decide.mutate('approved')} label={`Allow ${approval.command}`}>Allow</Button>
      <Button small disabled={decide.isPending} onClick={() => decide.mutate('denied')} label={`Refuse ${approval.command}`}>Refuse</Button>
    </Line>
  )
}

function Failure({ shown, clearing, onClear }: { shown: Extract<HomeLine, { kind: 'failure' }>; clearing: boolean; onClear: (id: string) => void }) {
  const { failure, opens } = shown
  return (
    <Line
      testId="attention-failure"
      badge={said('bad', `Failed ${ago(failure.failedAt)}`)}
      title={failure.title}
      detail={failure.reason}
      opens={opens}
      under={failure.handover ? (
        <details className="text-[11px]" data-testid="failure-handover">
          <summary className="cursor-pointer text-slate-400">Handover note, written after its access was revoked</summary>
          <p className="mt-1 whitespace-pre-wrap text-slate-300">{failure.handover}</p>
        </details>
      ) : undefined}
    >
      <Button small onClick={() => onClear(failure.id)} disabled={clearing} label={`Clear ${failure.title}`}>Clear</Button>
    </Line>
  )
}

function shownOf(shown: Exclude<HomeLine, { kind: 'approval' | 'failure' | 'signal' }>): Shown {
  const { opens } = shown
  switch (shown.kind) {
    case 'waiting':
      return { testId: 'needs-waiting', badge: said('warn', 'Waiting on you'), title: shown.item.title, detail: waitingText(shown.item), opens }
    case 'review':
      return { testId: 'needs-review', badge: said('warn', 'Ready for your review'), title: shown.story.title, detail: `${shown.story.plan} · Koala says it is done and shows its evidence.`, opens, go: 'Review' }
    case 'release':
      return { testId: 'needs-release', badge: said('warn', 'Waits for your yes'), title: `A release of ${shown.release.project}`, detail: `${shown.release.commit.slice(0, 8)} is on its preview since ${shownTime(shown.release.since)}; it goes live when you say so.`, opens }
    case 'design':
      return { testId: 'needs-design', badge: said('warn', 'Waits for a yes'), title: `A design waits for a yes in ${shown.design.project}`, detail: `${shown.design.title} · ${ago(shown.design.since)} in ${shown.design.roomTitle}`, opens }
    case 'named':
      return { testId: 'needs-named', badge: said('warn', 'Names you'), title: `${shown.message.by ?? 'Someone'} named you in ${shown.message.project}`, detail: `“${shown.message.said}” · ${ago(shown.message.at)} in ${shown.message.title}`, opens }
    case 'dependency': {
      const [down] = dependencyLines(shown.downs)
      return { testId: dependencyTestId(down!), badge: said('bad', down!.label), title: down!.title, detail: down!.text, note: down!.root ? undefined : down!.seenBy, opens }
    }
    case 'egress':
      return { testId: 'attention-egress-behind', badge: said('bad', 'Not synced'), title: 'Sandboxes\' egress proxy', detail: egressBehindLine(shown.behind), opens }
    case 'memory-keeping':
      return { testId: 'attention-memory-keeping', badge: said('bad', 'Not consolidated'), title: 'Your memories', detail: memoryKeepingLine(shown.down), opens }
    case 'app-logout':
      return { testId: 'attention-app-logout', badge: said('bad', 'Still signed in'), title: shown.logout.name, detail: appLogoutLine(shown.logout), opens }
    case 'withdrawn':
      return { testId: 'attention-bound-to-withdrawn', badge: said('warn', 'Store no longer offered'), title: shown.bound.projectName, detail: shown.bound.reason, opens }
    case 'cluster-unread':
      return { testId: 'attention-cluster-unread', badge: said('bad', 'Cluster unavailable'), title: shown.cluster.clusterName, detail: `What runs on it could not be read: ${shown.cluster.problem}.`, opens }
    case 'health':
      return { testId: 'attention-health', badge: <StateBadge state={shown.item.state} />, title: shown.item.subject.name, detail: shown.item.reasons.join('; '), opens }
    case 'workload': {
      const about = aboutLink(shown.workload.about)
      return {
        testId: 'attention-workload',
        badge: <WorkloadBadge state={shown.workload.state} />,
        title: shown.workload.name,
        detail: shown.workload.reasons.join('; '),
        note: `${shown.workload.namespace} on ${shown.workload.clusterName}${about ? `, ${about.label}` : ''}`,
        opens,
      }
    }
    case 'alert':
      return { testId: 'attention-alert', badge: said('bad', 'Alert'), title: shown.alert.summary, detail: shown.alert.since ? `since ${ago(shown.alert.since)}` : '', opens }
  }
}

function CouldNotRead({ unread, again }: { unread: HomeUnread; again: () => void }) {
  return (
    <ReadFailed
      unread={{ what: unread.what, error: new Error(unread.why), retry: again }}
      said={`Koala could not read ${unread.what}, so anything it would list is missing here: ${unread.why}`}
      className="mb-2"
    />
  )
}

export function NeedsYou({ quietWhenNothing = false }: { quietWhenNothing?: boolean }) {
  const queries = useQueryClient()
  const { data, isPending, unread, again } = useHome({ enabled: true })
  const reread = () => {
    void queries.invalidateQueries({ queryKey: homeKeys.view() })
    void queries.invalidateQueries({ queryKey: infrastructureKeys.overview() })
    void queries.invalidateQueries({ queryKey: pendingApprovalKeys.list() })
  }
  const clear = useMutation({ mutationFn: (ids?: string[]) => clearFailures(ids), onSuccess: reread })

  if (isPending) return quietWhenNothing ? null : <Card title="Needs you"><p role="status" className="text-sm text-slate-400">Reading what needs you…</p></Card>
  if (nothingRead(unread)) return <Card title="Needs you"><ReadFailed unread={unread} /></Card>
  if (!data) return null

  const { lines, unread: unreadSources, count } = data.needsYou
  const failures = lines.filter((one) => one.kind === 'failure')
  if (quietWhenNothing && !lines.length && !unreadSources.length && !unread) return null

  return (
    <Card
      title={count ? `Needs you · ${count}` : 'Needs you'}
      needs={count > 0}
      action={<span className="text-[11px] text-slate-500">checked {ago(data.checkedAt)}</span>}
    >
      {unread && <ReadFailed unread={unread} className="mb-2" />}
      {unreadSources.map((source) => <CouldNotRead key={source.what} unread={source} again={again} />)}
      {!lines.length && !unreadSources.length && <p className="text-sm text-emerald-300">Everything is healthy, and nothing waits on you.</p>}
      {lines.length > 0 && (
        <ul aria-label="Needs you" className="flex flex-col">
          {lines.map((shown) => {
            if (shown.kind === 'approval') return <Approval key={shown.id} shown={shown} onDecided={reread} />
            if (shown.kind === 'failure') return <Failure key={shown.id} shown={shown} clearing={clear.isPending} onClear={(id) => clear.mutate([id])} />
            if (shown.kind === 'signal') return <SignalRow key={shown.id} signal={shown.signal} className={`${line} flex-wrap gap-y-1 text-[12.5px]`} onChanged={reread} />
            return <Line key={shown.id} {...shownOf(shown)} />
          })}
        </ul>
      )}
      {failures.length > 1 && (
        <div className="mt-2 flex justify-end">
          <Button small onClick={() => clear.mutate(undefined)} disabled={clear.isPending}>Clear all {failures.length} failures</Button>
        </div>
      )}
      {clear.isError && <p className="mt-1 text-[11px] text-rose-300">{errorMessage(clear.error)}</p>}
    </Card>
  )
}
