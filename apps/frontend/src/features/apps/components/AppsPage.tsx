import { ExternalLink, Plus, Settings2, Shield, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useInfrastructure, type Cluster } from '../../infrastructure'
import { StateBadge, bytes, percent, rate, seconds } from '../../monitoring'
import { useCan, useShellStore } from '../../platform'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { safeHref } from '../../../shared/lib/safe-href'
import { unreadOf } from '../../../shared/lib/unread'
import { errorMessage } from '../../../api/client'
import { useAskAgain, useWithdrawAsk } from '../api/deployments'
import { appHash, newAppHash } from '../lib/app-address'
import { askSaid, machineWaitSaid } from '../lib/app-ask'
import { appRows } from '../lib/app-rows'
import { NO_WEB_UI_APP_TYPES } from '../lib/app-ui'
import { deployStatusClass } from '../lib/deploy-status'
import type { Deployment } from '../types/deployment'

const said = 'mt-1 text-[11px]'

function Measured({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wider text-slate-500">{name}</dt>
      <dd className="text-[12px] text-slate-300">{children}</dd>
    </div>
  )
}

export function AppsPage({ deployments, clusters, read }: { deployments: Deployment[]; clusters: Cluster[]; read: boolean }) {
  const view = useInfrastructure()
  const healthUnread = unreadOf({ 'apps\' health': view })
  const setConfirmDestroy = useShellStore((s) => s.setConfirmDestroy)
  const withdraw = useWithdrawAsk()
  const again = useAskAgain()
  const can = useCan()
  const canRun = (app: { can?: ('run')[] }) => can('run', app)
  const rows = appRows(deployments, view.data?.monitoring.apps ?? [])
  const clusterName = (id: string) => clusters.find((cluster) => cluster.id === id)?.name ?? 'a cluster that is gone'

  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader
        title="Apps"
        about="What Koala runs for you on your machines."
        action={<ButtonLink href={newAppHash()} look="primary"><Plus size={14} /> Add an app</ButtonLink>}
      />
      {healthUnread && <ReadFailed unread={healthUnread} className="mb-4" />}
      {rows.length === 0 && (read
        ? <p className="text-sm text-slate-400">You have no apps yet. Add one, or ask Koala.</p>
        : <p role="status" className="text-sm text-slate-400">Reading your apps…</p>)}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
        {rows.map(({ deployment: app, health }) => (
          <article key={app.id} data-testid="app-row" className="flex flex-col rounded-[10px] border border-[var(--bark-600)] bg-[var(--bark-800)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <a href={appHash(app.id)} className="text-sm font-semibold text-slate-100 hover:underline">{app.name}</a>
              <span className="rounded border border-[var(--bark-600)] px-1.5 text-[10px] uppercase text-slate-400">{app.appType || 'odoo'}</span>
              {app.vpnEnabled && <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-300"><Shield size={10} /> VPN</span>}
            </div>
            <div className="text-[11px] text-slate-500">{clusterName(app.clusterId)} · {app.strategy || 'helm'}</div>
            <div className="mt-1 flex flex-wrap gap-x-3">
              {app.status === 'running' && app.url && !NO_WEB_UI_APP_TYPES.has(app.appType || '') && (
                <a href={safeHref(app.url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline">Open <ExternalLink size={10} /></a>
              )}
              {app.isExposed && app.exposureUrl && (
                <a href={safeHref(app.exposureUrl + (app.exposurePath || ''))} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-emerald-300 hover:underline">
                  {app.exposureUrl}{app.exposurePath || ''} <ExternalLink size={10} />
                </a>
              )}
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
              <Measured name="Status">
                <span data-testid="app-status" title={app.healthReason || undefined} className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${deployStatusClass(app.status)}`}>{app.status}</span>
              </Measured>
              <Measured name="Health">
                <div data-testid="app-health">
                  {health ? <StateBadge state={health.state} /> : healthUnread ? <span className="text-[11px] text-amber-300">Not read</span> : <span className="text-[11px] text-slate-500">Not checked yet</span>}
                  {health && health.reasons.length > 0 && <div className="mt-0.5 text-[11px] text-slate-500">{health.reasons.join('; ')}</div>}
                </div>
              </Measured>
              <Measured name="Up, day">{percent(health?.numbers.uptimeDay)}</Measured>
              <Measured name="Response">{seconds(health?.numbers.responseSeconds)}</Measured>
              <Measured name="Requests">{health ? rate(health.numbers.requestsPerSecond) : '—'}</Measured>
              <Measured name="Memory">{health?.memoryShare !== undefined ? percent(health.memoryShare) : bytes(health?.numbers.memoryBytes)}</Measured>
              <Measured name="CPU">{percent(health?.cpuShare)}</Measured>
            </dl>
            {app.asked && (
              <div className={`${said} text-amber-300`} data-testid="app-ask">
                {askSaid(app.asked)}{' '}
                {canRun(app) && app.asked.refused && <button type="button" className="mr-2 underline hover:text-amber-100" disabled={again.isPending} onClick={() => again.mutate(app.id)}>Ask again</button>}
                {canRun(app) && <button type="button" className="underline hover:text-amber-100" disabled={withdraw.isPending} onClick={() => withdraw.mutate(app.id)}>Withdraw it</button>}
                {withdraw.isError && withdraw.variables === app.id && <span className="block text-rose-300">{errorMessage(withdraw.error)}</span>}
                {again.isError && again.variables === app.id && <span className="block text-rose-300">{errorMessage(again.error)}</span>}
              </div>
            )}
            {app.waitsFor && <div className={`${said} text-amber-300`} data-testid="app-waits-for-machine">{machineWaitSaid(app.status, app.waitsFor)}</div>}
            {app.status === 'failed' && app.failure && <div className={`${said} text-red-300`} data-testid="app-failure">{app.failure}</div>}
            {app.listing && !app.listing.checked && <div className={`${said} text-amber-300`} data-testid="app-not-checked">Not checked just now, so this may be out of date: {app.listing.why}</div>}
            {app.listing?.checked && !app.listing.onCluster && (app.status === 'running' || app.status === 'unhealthy') && <div className={`${said} text-red-300`} data-testid="app-not-on-cluster">Not on its cluster: nothing of it runs there. Destroy it or deploy it again.</div>}
            <div className="mt-auto flex justify-end gap-1.5 pt-3">
              <ButtonLink small href={appHash(app.id)} label={`Manage ${app.name}`}><Settings2 size={11} /> Manage</ButtonLink>
              <Button small look="danger" onClick={() => setConfirmDestroy({ type: 'app', id: app.id, name: app.name, isAbort: app.status === 'deploying' })} label={`Destroy ${app.name}`}><Trash2 size={11} /> {app.status === 'deploying' ? 'Abort' : 'Destroy'}</Button>
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
