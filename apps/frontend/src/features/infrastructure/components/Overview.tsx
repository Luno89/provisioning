import { useEffect } from 'react'
import { SignalRow } from '../../engine'
import { CheckCircle2, Hand, Loader2, XCircle } from 'lucide-react'
import { errorMessage } from '../../../api/client'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { ago } from '../../projects'
import { EpisodeList, FiringList, RuleList, Section, StateBadge } from '../../monitoring'
import { useAlerts } from '../../monitoring'
import { hashFor } from '../lib/opens'
import { formatHash } from '../../platform'
import { appLogoutLine, dependencyLines, dependencyTestId, egressBehindLine, memoryKeepingLine } from '../lib/dependency-lines'
import { AppsSection } from './AppsSection'
import { ClustersSection } from './ClustersSection'
import { KoalaSection } from './KoalaSection'
import { ModelTrafficSection } from './ModelTrafficSection'
import { ProvisioningCard } from './ProvisioningCard'
import { Button } from '../../../shared/components/Button'
import { WorkloadBadge } from './Parts'
import RunningSection from './RunningSection'
import { aboutLink, healthHash, sectionAnchor, useClearFailures, useInfrastructure, useRefreshInfrastructure, waitingText, type SectionId } from '../shared'

const OVERVIEW_TOP = 'infrastructure-top'

const row = 'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)]/40 px-3 py-2 text-[12px]'

function NeedsAttention() {
  const view = useInfrastructure()
  const clear = useClearFailures()
  const refresh = useRefreshInfrastructure()

  if (view.isPending) return <Section title="Needs attention"><div className="flex items-center gap-2 text-[12px] text-slate-400"><Loader2 size={14} className="animate-spin" /> Reading every cluster and what runs…</div></Section>
  const unread = unreadOf({ 'clusters and what runs': view })
  if (nothingRead(unread)) return <Section title="Needs attention"><ReadFailed unread={unread} /></Section>
  if (!view.data) return null

  const { monitoring, workloads, unreadClusters, waiting, failures, runningProblem, dependencies, dependenciesUnread, egressBehind, memoryKeepingDown, signals = [], boundToWithdrawn, appLogouts } = view.data
  const notAnswering = dependencyLines(dependencies)
  const logoutsWaiting = appLogouts?.waiting ?? []
  const nothing = !notAnswering.length && !dependenciesUnread && !egressBehind && !memoryKeepingDown && !signals.length && !boundToWithdrawn.length && !logoutsWaiting.length && !appLogouts?.unread && !waiting.length && !monitoring.attention.length && !workloads.length && !unreadClusters.length && !failures.length && !monitoring.firing.length

  return (
    <Section title="Needs attention" right={<span className="text-[11px] text-slate-500">checked {ago(monitoring.checkedAt)}</span>}>
      {unread && <ReadFailed unread={unread} className="mb-2" />}
      {nothing ? (
        <p className="flex items-center gap-2 text-[12px] text-emerald-300"><CheckCircle2 size={14} /> {runningProblem ? 'Everything is healthy.' : 'Everything is healthy, and nothing waits on you.'}</p>
      ) : (
        <ul className="space-y-1.5" aria-label="Needs attention">
          {notAnswering.map((line) => (
            <li key={line.key} className={row} data-testid={dependencyTestId(line)}>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> {line.label}</span>
              <span className="font-semibold text-slate-100">{line.title}</span>
              <span className="text-slate-400">{line.text}</span>
              {!line.root && <span className="text-[11px] text-slate-500">{line.seenBy}</span>}
            </li>
          ))}
          {dependenciesUnread && (
            <li className={row} data-testid="attention-dependencies-unread">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Not known</span>
              <span className="font-semibold text-slate-100">What the workers see of their dependencies</span>
              <span className="text-slate-400">It could not be read, so a dependency they cannot reach would not show here: {dependenciesUnread}</span>
            </li>
          )}
          {egressBehind && (
            <li className={row} data-testid="attention-egress-behind">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Not synced</span>
              <span className="font-semibold text-slate-100">Sandboxes' egress proxy</span>
              <span className="text-slate-400">{egressBehindLine(egressBehind)}</span>
            </li>
          )}
          {memoryKeepingDown && (
            <li className={row} data-testid="attention-memory-keeping">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Not consolidated</span>
              <span className="font-semibold text-slate-100">Your memories</span>
              <span className="text-slate-400">{memoryKeepingLine(memoryKeepingDown)}</span>
            </li>
          )}
          {logoutsWaiting.map((logout) => (
            <li key={`${logout.app}:${logout.since}:${logout.email ?? ''}`} className={row} data-testid="attention-app-logout">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Still signed in</span>
              <span className="font-semibold text-slate-100">{logout.name}</span>
              <span className="text-slate-400">{appLogoutLine(logout)}</span>
            </li>
          ))}
          {appLogouts?.unread && (
            <li className={row} data-testid="attention-app-logouts-unread">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Not known</span>
              <span className="font-semibold text-slate-100">Whether your apps took every logout</span>
              <span className="text-slate-400">Root could not be asked, so an app still holding someone's session would not show here: {appLogouts.unread}</span>
            </li>
          )}
          {boundToWithdrawn.map((bound) => (
            <li key={`${bound.projectId}:${bound.appId}`}>
              <a href={hashFor({ kind: 'project', id: bound.projectId })} className={`${row} hover:bg-[var(--bark-800)]`} data-testid="attention-bound-to-withdrawn">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300"><XCircle size={11} /> Store no longer offered</span>
                <span className="font-semibold text-slate-100">{bound.projectName}</span>
                <span className="text-slate-400">{bound.reason}</span>
              </a>
            </li>
          ))}
          {signals.map((signal) => (
            <SignalRow key={signal.id} signal={signal} className={row} onChanged={refresh} />
          ))}
          {unreadClusters.map((cluster) => (
            <li key={cluster.clusterId}>
              <a href={formatHash('infrastructure', ['cluster', cluster.clusterId])} className={`${row} hover:bg-[var(--bark-800)]`}>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Cluster unavailable</span>
                <span className="font-semibold text-slate-100">{cluster.clusterName}</span>
                <span className="text-slate-400">What runs on it could not be read: {cluster.problem}.</span>
              </a>
            </li>
          ))}
          {waiting.map((item) => (
            <li key={item.workflowId}>
              <a href={hashFor(item.opens)} className={`${row} hover:bg-[var(--bark-800)]`}>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300"><Hand size={11} /> Waiting on you</span>
                <span className="font-semibold text-slate-100">{item.title}</span>
                <span className="text-slate-400">{waitingText(item)}</span>
              </a>
            </li>
          ))}
          {monitoring.attention.map((item) => (
            <li key={`${item.subject.kind}:${item.subject.id}`}>
              <a href={healthHash(item.subject.kind, item.subject.id)} className={`${row} hover:bg-[var(--bark-800)]`}>
                <StateBadge state={item.state} />
                <span className="font-semibold text-slate-100">{item.subject.name}</span>
                <span className="text-slate-400">{item.reasons.join('; ')}</span>
              </a>
            </li>
          ))}
          {workloads.map((workload) => {
            const about = aboutLink(workload.about)
            return (
              <li key={`${workload.clusterId}/${workload.namespace}/${workload.kind}/${workload.name}`}>
                <a href={healthHash('cluster', workload.clusterId)} className={`${row} hover:bg-[var(--bark-800)]`} data-testid="attention-workload">
                  <WorkloadBadge state={workload.state} />
                  <span className="font-semibold text-slate-100">{workload.name}</span>
                  <span className="text-[11px] text-slate-500">{workload.namespace} on {workload.clusterName}{about ? `, ${about.label}` : ''}</span>
                  <span className="text-slate-400">{workload.reasons.join('; ')}</span>
                </a>
              </li>
            )
          })}
          {failures.map((failure) => (
            <li key={failure.id} className={row} data-testid="attention-failure">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-300"><XCircle size={11} /> Failed {ago(failure.failedAt)}</span>
              <a href={hashFor(failure.opens)} className="font-semibold text-slate-100 hover:underline">{failure.title}</a>
              <span className="flex-1 text-slate-400">{failure.reason}</span>
              <Button small onClick={() => clear.mutate([failure.id])} disabled={clear.isPending} label={`Clear ${failure.title}`}>Clear</Button>
              {failure.handover && (
                <details className="basis-full text-[11px]" data-testid="failure-handover">
                  <summary className="cursor-pointer text-slate-400">Handover note, written after its access was revoked</summary>
                  <p className="mt-1 whitespace-pre-wrap text-slate-300">{failure.handover}</p>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {failures.length > 1 && (
        <div className="flex justify-end">
          <Button small onClick={() => clear.mutate(undefined)} disabled={clear.isPending}>Clear all {failures.length} failures</Button>
        </div>
      )}
      {clear.isError && <p className="text-[11px] text-rose-300">{errorMessage(clear.error)}</p>}
      {runningProblem && <p className="text-[11px] text-amber-300">What runs cannot be read: {runningProblem}.</p>}
      <FiringList firing={monitoring.firing} />
    </Section>
  )
}

export function Overview({ focus }: { focus?: SectionId }) {
  const alerts = useAlerts()
  const alertsUnread = unreadOf({ alerts })
  const loaded = Boolean(useInfrastructure().data)

  const settled = focus ? loaded : false
  useEffect(() => {
    document.getElementById(focus ? sectionAnchor(focus) : OVERVIEW_TOP)?.scrollIntoView({ block: 'start' })
  }, [focus, settled])

  return (
    <div className="scroll-mt-24 space-y-6" id={OVERVIEW_TOP} data-testid="infrastructure-overview">
      <NeedsAttention />
      <AppsSection />
      <ClustersSection />
      <RunningSection />
      <ModelTrafficSection />
      <ProvisioningCard />
      <KoalaSection />

      <Section title="Alerts set">
        {alertsUnread && <ReadFailed unread={alertsUnread} />}
        {alerts.data ? <RuleList rules={alerts.data.rules} /> : alertsUnread ? null : <Loader2 size={12} className="animate-spin text-slate-500" />}
      </Section>
      <Section title="Alert history">
        {alerts.data ? <EpisodeList episodes={alerts.data.episodes} /> : alertsUnread ? null : <Loader2 size={12} className="animate-spin text-slate-500" />}
      </Section>
    </div>
  )
}

export default Overview
