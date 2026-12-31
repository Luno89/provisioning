import { useQuery } from '@tanstack/react-query'
import { Play } from 'lucide-react'
import { credentialKeys, listLlmProviders } from '../../infrastructure'
import { machineHash, useLocalAgentDevices } from '../../machines'
import { runModelHash, settingsHash } from '../../platform'
import { ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import { State } from '../../../shared/components/State'
import { unreadOf } from '../../../shared/lib/unread'
import { listModels, providerKeys, useModelTraffic } from '../api'
import { isLocal } from '../lib/model-groups'
import { otherTraffic, trafficSaid } from '../lib/model-traffic'
import { subscriptionRows } from '../lib/subscriptions'
import { DefaultModelPicker } from './DefaultModelPicker'
import { DownloadedOnMachines, OnYourMachines } from './LocalModels'
import { RunModel } from './RunModel'

const quiet = 'text-sm text-slate-400'

const SAID_OF_TONE = { good: 'ready', warn: 'needs you', off: 'offline' } as const

function MachineSubscriptions() {
  const devices = useLocalAgentDevices()
  const unread = unreadOf({ machines: devices })
  const rows = subscriptionRows(devices.data ?? [])
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      {devices.data && rows.length === 0 && <p className={quiet}>None of your machines has a coding agent. One a machine finds, such as Claude Code or Codex, brings the models of the subscription it is signed in to.</p>}
      {rows.length > 0 && (
        <Rows label="From subscriptions on your machines">
          {rows.map((row) => (
            <Row key={row.key} title={row.title} detail={row.detail} lead={<State tone={row.tone}>{SAID_OF_TONE[row.tone]}</State>}>
              {row.needsSignIn
                ? <ButtonLink small look="primary" href={machineHash(row.machineId, 'agents')} label={`Choose how ${row.title} signs in on ${row.machineName}`}>Choose how it signs in</ButtonLink>
                : <ButtonLink small href={machineHash(row.machineId, 'agents')} label={`${row.title} on ${row.machineName}`}>On {row.machineName}</ButtonLink>}
            </Row>
          ))}
        </Rows>
      )}
    </>
  )
}

function Providers({ now = () => Date.now() }: { now?: () => number }) {
  const providers = useQuery({ queryKey: credentialKeys.llm(), queryFn: listLlmProviders })
  const models = useQuery({ queryKey: providerKeys.list(), queryFn: listModels })
  const traffic = useModelTraffic()
  const unread = unreadOf({ 'model providers': providers })
  const elsewhere = traffic.data && models.data ? otherTraffic(traffic.data, models.data.filter(isLocal).map((model) => model.id)) : []
  return (
    <>
      <p className={`${quiet} mb-1`}>Their keys are kept under Settings, Connections.</p>
      {providers.isPending && <p role="status" className={quiet}>Reading your providers…</p>}
      {unread && <ReadFailed unread={unread} />}
      {providers.data && (
        <Rows label="Providers">
          {providers.data.map((provider) => {
            const connected = provider.modelCount > 0 || provider.hasKey
            return (
              <Row
                key={provider.key}
                title={provider.label}
                detail={connected ? `connected · ${provider.modelCount} model${provider.modelCount === 1 ? '' : 's'}` : 'not connected'}
                lead={<State tone={connected ? 'good' : 'off'}>{connected ? 'on' : 'off'}</State>}
              >
                {connected
                  ? <ButtonLink small href={settingsHash('connections')} label={`Manage the ${provider.label} key`}>Manage key</ButtonLink>
                  : <ButtonLink small href={settingsHash('connections')} label={`Connect ${provider.label}`}>Connect</ButtonLink>}
              </Row>
            )
          })}
        </Rows>
      )}
      {elsewhere.length > 0 && (
        <div className="mt-3 border-t border-[var(--bark-700)] pt-3">
          <p className={quiet}>Called through a provider since Koala&rsquo;s server started. Each model takes one request at a time; the rest wait in its queue, and it pauses when the server says it is busy.</p>
          <Rows label="Traffic of models that run elsewhere">
            {elsewhere.map((bucket) => <Row key={bucket.key} title={bucket.label} detail={trafficSaid(bucket, now())} />)}
          </Rows>
        </div>
      )}
    </>
  )
}

export function ModelsPage() {
  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-4">
      <PageHeader
        title="Models"
        about="What Koala and its agents think with: models running on your machines, and providers you connect."
        action={<ButtonLink look="primary" href={runModelHash()}><Play size={14} /> Run a model</ButtonLink>}
      />
      <Card title="Koala thinks with"><DefaultModelPicker /></Card>
      <Card title="Running on your machines"><OnYourMachines /></Card>
      <Card title="From subscriptions on your machines"><MachineSubscriptions /></Card>
      <Card title="Providers"><Providers /></Card>
      <Card title="Downloaded, not running"><DownloadedOnMachines /></Card>
    </div>
  )
}

export function RunModelPage({ machine, onBack }: { machine?: string | undefined; onBack: () => void }) {
  return (
    <div className="mx-auto w-full max-w-[760px]">
      <PageHeader
        title="Run a model"
        about="Pick a machine and a model. Koala picks how to serve it for that machine's GPU; you only choose the variant when a format needs one."
        back={{ label: 'Models', onBack }}
      />
      <Card><RunModel {...(machine === undefined ? {} : { machine })} /></Card>
    </div>
  )
}
