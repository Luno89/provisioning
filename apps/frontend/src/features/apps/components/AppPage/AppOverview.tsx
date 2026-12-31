import { AlertTriangle, Cpu, Shield } from 'lucide-react'
import type { Cluster } from '../../../infrastructure'
import { AppHealth, healthHash } from '../../../monitoring'
import { Button, ButtonLink } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import { Row, Rows } from '../../../../shared/components/Rows'
import { safeHref } from '../../../../shared/lib/safe-href'
import { useAppCatalogue, useInitialLogs } from '../../api/deployments'
import type { AppTab } from '../../lib/app-address'
import { addressesOf } from '../../lib/app-state'
import { NO_WEB_UI_APP_TYPES } from '../../lib/app-ui'
import { recognitionSaid } from '../../lib/photo-recognition'
import type { Deployment } from '../../types/deployment'
import { ModelStartupPanel } from '../ModelStartupPanel'
import { GameConnect } from './AppConfig'

const LOG_END_LINES = 15

function Address({ at }: { at: string }) {
  return <a href={safeHref(at)} target="_blank" rel="noreferrer" className="block text-[var(--leaf-light)] underline underline-offset-2 hover:text-white">{at}</a>
}

function WhereItIs({ deployment, cluster, onTab }: { deployment: Deployment; cluster: Cluster | undefined; onTab: (tab: AppTab) => void }) {
  const addresses = addressesOf(deployment)
  const game = NO_WEB_UI_APP_TYPES.has(deployment.appType || '')
  const none = addresses.public === undefined && addresses.local === undefined
  return (
    <Card title="Where it is">
      <Rows label="Where it is">
        {!game && (
          <Row
            title="Address"
            detail={none ? 'No address yet. Give it one under Settings.' : <>{addresses.public && <Address at={addresses.public} />}{addresses.local && <Address at={addresses.local} />}</>}
          />
        )}
        {!game && (
          <Row title="Who can open it" detail={deployment.publicAccess === 'public' ? 'Public: anyone with the address' : 'Private: Koala sign-in required'}>
            <Button small onClick={() => onTab('people')}>People</Button>
          </Row>
        )}
        <Row title="Runs on" detail={cluster ? cluster.name : 'A machine that is gone'}>
          {cluster && <ButtonLink small href={healthHash('cluster', cluster.id)} label={`Open ${cluster.name}`}>Open</ButtonLink>}
        </Row>
      </Rows>
    </Card>
  )
}

export function AppOverview({ deployment, clusters, onTab }: { deployment: Deployment; clusters: Cluster[]; onTab: (tab: AppTab) => void }) {
  const cluster = clusters.find((one) => one.id === deployment.clusterId)
  const catalogue = useAppCatalogue().data ?? []
  const pinnedRadiance = catalogue.find((entry) => entry.id === 'radiance')?.uiDefaults?.pinned
  const failed = deployment.status === 'failed'
  const log = useInitialLogs({ type: 'app', id: deployment.id }, failed).data
  const notes = deployment.deployNotes ?? []

  return (
    <div className="flex flex-col gap-4">
      {notes.length > 0 && (
        <ul data-testid="deploy-notes" className="flex flex-col gap-2 rounded-[10px] border border-amber-500/30 bg-amber-950/20 p-4 text-[12px] text-amber-200/90">
          {notes.map((line) => (
            <li key={line} className="flex gap-2"><AlertTriangle size={14} className="shrink-0 text-amber-400" aria-hidden />{line}</li>
          ))}
        </ul>
      )}
      {deployment.status === 'running' && deployment.healthReason && (
        <div role="status" aria-label="What of it does not run" className="flex gap-2 whitespace-pre-wrap rounded-[10px] border border-amber-500/30 bg-amber-950/20 p-4 text-[12px] text-amber-200/90">
          <AlertTriangle size={14} className="shrink-0 text-amber-400" aria-hidden />{deployment.healthReason}
        </div>
      )}
      {deployment.status === 'deploying' && deployment.startup && <ModelStartupPanel startup={deployment.startup} />}
      {deployment.status === 'unhealthy' && (
        <Card needs>
          <div className="flex flex-col gap-3">
            <h2 className="flex items-center gap-2 text-base font-semibold text-amber-300">
              <AlertTriangle size={18} aria-hidden />
              {deployment.serverStopped ? 'Stopped: the model server will not start as it is set up' : 'Deployed, but not running'}
            </h2>
            {deployment.serverStopped ? (
              <p className="text-sm text-slate-300">
                It crashed the same way at the same point of its start twice, so it would only
                crash again. Koala stopped it so it no longer holds the GPU. Below is what
                failed, in the server's own words. Change its settings and deploy it again.
              </p>
            ) : (
              <p className="text-sm text-slate-300">
                The deploy finished and the Kubernetes objects were created correctly — the
                container inside them isn't staying up. Below is why, as Koala read it from
                its pod: the container's state, how it last ended, the pod's warnings and the
                end of the log it wrote before it last ended. The pod is left in place; remove
                this app under Settings when you're done looking.
              </p>
            )}
            {deployment.healthReason && (
              <div className="whitespace-pre-wrap rounded-lg border border-amber-500/20 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-amber-200/90">{deployment.healthReason}</div>
            )}
            {deployment.serverStopped && (
              <div className="flex justify-end"><Button look="primary" small onClick={() => onTab('settings')}>Change its settings and deploy again</Button></div>
            )}
          </div>
        </Card>
      )}
      {failed && (
        <div className="flex flex-col gap-3 rounded-[10px] border border-red-500/30 bg-red-950/20 p-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-red-400"><AlertTriangle size={18} aria-hidden />Setting it up failed</h2>
          {deployment.failure && (
            <div data-testid="deploy-failure" className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded-lg border border-red-500/20 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-red-200/90">{deployment.failure}</div>
          )}
          <p className="text-sm text-slate-300">Below is the end of the log of setting it up:</p>
          <div className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-red-500/20 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-red-200/90">
            {log?.content ? log.content.trim().split('\n').slice(-LOG_END_LINES).join('\n') : 'No log of setting it up was found.'}
          </div>
          <div className="flex justify-end"><Button small onClick={() => onTab('logs')}>See the whole log</Button></div>
        </div>
      )}
      <WhereItIs deployment={deployment} cluster={cluster} onTab={onTab} />
      {NO_WEB_UI_APP_TYPES.has(deployment.appType || '') && <GameConnect meshIp={cluster?.meshIp} />}
      {deployment.appType === 'immich' && (
        <div className="flex items-start gap-3 rounded-[10px] border border-[var(--bark-600)] bg-[var(--bark-800)] p-4 text-xs text-slate-300">
          <Cpu size={16} className="mt-0.5 shrink-0 text-sky-400" aria-hidden />
          <p data-testid="photo-recognition">{recognitionSaid(deployment, cluster)}</p>
        </div>
      )}
      {deployment.appType === 'radiance' && (
        <div className="flex items-start gap-3 rounded-[10px] border border-[var(--bark-600)] bg-[var(--bark-800)] p-4 text-xs text-slate-300">
          <Shield size={16} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
          <div className="space-y-1">
            <div className="font-bold text-slate-200">{pinnedRadiance ? `Runs ${pinnedRadiance}, the build Koala pins.` : 'Runs the pinned Radiance build.'}</div>
            <p className="text-slate-400">
              Only Radiance&apos;s pods run with <span className="font-mono text-slate-200">seccomp=unconfined</span> and unlimited <span className="font-mono text-slate-200">memlock</span> (<span className="font-mono text-slate-200">IPC_LOCK</span>), which Radiance requires to start on AMD GPUs.
            </p>
          </div>
        </div>
      )}
      <AppHealth deploymentId={deployment.id} />
    </div>
  )
}
