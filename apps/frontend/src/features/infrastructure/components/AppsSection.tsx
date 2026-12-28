import { ExternalLink, Plus, Settings2, Shield, Trash2 } from 'lucide-react'
import { deployStatusClass } from '../lib/deploy-status'
import { NO_WEB_UI_APP_TYPES } from '../lib/app-ui'
import { useCan, useShellStore } from '../../platform'
import { Section, StateBadge } from '../../monitoring'
import { useShellContext } from '../hooks/shell-context'
import { Button } from '../../../shared/components/Button'
import { appRows, bytes, healthHash, percent, rate, seconds, useInfrastructure } from '../shared'
import { safeHref } from '../../../shared/lib/safe-href'
import { errorMessage } from '../../../api/client'
import { askSaid, machineWaitSaid } from '../lib/app-ask'
import { useAskAgain, useWithdrawAsk } from '../api/deployments'

export function AppsSection() {
  const ctx = useShellContext()
  const view = useInfrastructure()
  const setConfirmDestroy = useShellStore((s) => s.setConfirmDestroy)
  const withdraw = useWithdrawAsk()
  const again = useAskAgain()
  const can = useCan()
  const canRun = (app: { can?: ('run')[] }) => can('run', app)
  if (!ctx) return null
  const rows = appRows(ctx.deployments, view.data?.monitoring.apps ?? [])
  const clusterName = (id: string) => ctx.clusters.find((cluster) => cluster.id === id)?.name ?? 'a cluster that is gone'

  return (
    <Section
      id="infrastructure-apps"
      title={`Apps${rows.length ? ` · ${rows.length}` : ''}`}
      right={(
        <button type="button" onClick={() => ctx.setShowAppModal(true)} className="flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-blue-500">
          <Plus size={14} /> Deploy an app
        </button>
      )}
    >
      {rows.length ? (
        <div className="overflow-x-auto rounded-md border border-[var(--bark-700)]">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-[var(--bark-900)] text-[11px] text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">App</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Health</th>
                <th className="px-3 py-2 font-medium">Up, day</th>
                <th className="px-3 py-2 font-medium">Response</th>
                <th className="px-3 py-2 font-medium">Requests</th>
                <th className="px-3 py-2 font-medium">Memory</th>
                <th className="px-3 py-2 font-medium">CPU</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ deployment: app, health }) => (
                <tr key={app.id} className="border-t border-[var(--bark-700)] align-top" data-testid="app-row">
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded border border-[var(--bark-600)] px-1.5 text-[10px] uppercase text-slate-400">{app.appType || 'odoo'}</span>
                      <a href={healthHash('app', app.id)} className="font-semibold text-slate-100 hover:underline">{app.name}</a>
                      {app.vpnEnabled && <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-300"><Shield size={10} /> VPN</span>}
                    </div>
                    <div className="text-[11px] text-slate-500">{clusterName(app.clusterId)} · {app.strategy || 'helm'}</div>
                    {app.status === 'running' && app.url && !NO_WEB_UI_APP_TYPES.has(app.appType || '') && (
                      <a href={safeHref(app.url)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-blue-300 hover:underline">Open <ExternalLink size={10} /></a>
                    )}
                    {app.isExposed && app.exposureUrl && (
                      <a href={safeHref(app.exposureUrl + (app.exposurePath || ''))} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-1 text-[11px] text-emerald-300 hover:underline">
                        {app.exposureUrl}{app.exposurePath || ''} <ExternalLink size={10} />
                      </a>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span data-testid="app-status" title={app.healthReason || undefined} className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${deployStatusClass(app.status)}`}>{app.status}</span>
                    {app.asked && (
                      <div className="mt-0.5 max-w-[16rem] text-[11px] text-amber-300" data-testid="app-ask">
                        {askSaid(app.asked)}{' '}
                        {canRun(app) && app.asked.refused && <button type="button" className="mr-2 underline hover:text-amber-100" disabled={again.isPending} onClick={() => again.mutate(app.id)}>Ask again</button>}
                        {canRun(app) && <button type="button" className="underline hover:text-amber-100" disabled={withdraw.isPending} onClick={() => withdraw.mutate(app.id)}>Withdraw it</button>}
                        {withdraw.isError && withdraw.variables === app.id && <span className="block text-rose-300">{errorMessage(withdraw.error)}</span>}
                        {again.isError && again.variables === app.id && <span className="block text-rose-300">{errorMessage(again.error)}</span>}
                      </div>
                    )}
                    {app.waitsFor && <div className="mt-0.5 max-w-[16rem] text-[11px] text-amber-300" data-testid="app-waits-for-machine">{machineWaitSaid(app.status, app.waitsFor)}</div>}
                    {app.status === 'failed' && app.failure && <div className="mt-0.5 max-w-[16rem] text-[11px] text-red-300" data-testid="app-failure">{app.failure}</div>}
                    {app.listing && !app.listing.checked && <div className="mt-0.5 max-w-[16rem] text-[11px] text-amber-300" data-testid="app-not-checked">Not checked just now, so this may be out of date: {app.listing.why}</div>}
                    {app.listing?.checked && !app.listing.onCluster && (app.status === 'running' || app.status === 'unhealthy') && <div className="mt-0.5 max-w-[16rem] text-[11px] text-red-300" data-testid="app-not-on-cluster">Not on its cluster: nothing of it runs there. Destroy it or deploy it again.</div>}
                  </td>
                  <td className="px-3 py-2" data-testid="app-health">
                    {health ? <StateBadge state={health.state} /> : <span className="text-[11px] text-slate-500">Not checked yet</span>}
                    {health && health.reasons.length > 0 && <div className="mt-0.5 max-w-[16rem] text-[11px] text-slate-500">{health.reasons.join('; ')}</div>}
                  </td>
                  <td className="px-3 py-2 text-slate-300">{percent(health?.numbers.uptimeDay)}</td>
                  <td className="px-3 py-2 text-slate-300">{seconds(health?.numbers.responseSeconds)}</td>
                  <td className="px-3 py-2 text-slate-300">{health ? rate(health.numbers.requestsPerSecond) : '—'}</td>
                  <td className="px-3 py-2 text-slate-300">{health?.memoryShare !== undefined ? percent(health.memoryShare) : bytes(health?.numbers.memoryBytes)}</td>
                  <td className="px-3 py-2 text-slate-300">{percent(health?.cpuShare)}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1.5">
                      <Button small onClick={() => ctx.openDashboard('app', app.id)} label={`Manage ${app.name}`}><Settings2 size={11} /> Manage</Button>
                      <Button small look="danger"onClick={() => setConfirmDestroy({ type: 'app', id: app.id, name: app.name, isAbort: app.status === 'deploying' })} label={`Destroy ${app.name}`}><Trash2 size={11} /> {app.status === 'deploying' ? 'Abort' : 'Destroy'}</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-[12px] text-slate-500">You have no apps deployed. Deploy one, or ask Koala.</p>}
    </Section>
  )
}

export default AppsSection
