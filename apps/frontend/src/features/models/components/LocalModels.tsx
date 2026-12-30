import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { appHash } from '../../apps'
import { clusterKeys, listClusters, type Cluster } from '../../infrastructure'
import { bytes } from '../../monitoring'
import { runModelHash, settingsHash } from '../../platform'
import { listModels, providerKeys, setDefaultModel, useModelTraffic, type ModelProvider } from '../api'
import { vendorsOf } from '../lib/local-run'
import { formatContext, isLocal } from '../lib/model-groups'
import { deployedModelName } from '../lib/model-label'
import { trafficOf, trafficSaid } from '../lib/model-traffic'
import { localAgentKeys, listMachineModels, machineHash, ModelRemovalAsked, useLocalAgentDevices, useMachineModelsLive, useModelRemoval, type LocalAgentDevice } from '../../machines'
import { errorMessage } from '../../../api/client'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import { Button, ButtonLink } from '../../../shared/components/Button'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import { State } from '../../../shared/components/State'

const quiet = 'text-sm text-slate-400'

export function OnYourMachines({ now = () => Date.now() }: { now?: () => number }) {
  const qc = useQueryClient()
  const modelsRead = useQuery({ queryKey: providerKeys.list(), queryFn: listModels })
  const clustersRead = useQuery({ queryKey: clusterKeys.list(), queryFn: listClusters })
  const traffic = useModelTraffic()
  const makeDefault = useMutation({
    mutationFn: (id: string) => setDefaultModel(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['default-model'] }),
  })
  const unread = unreadOf({ models: modelsRead, clusters: clustersRead })
  const trafficUnread = unreadOf({ 'model traffic': traffic })
  const local = (modelsRead.data ?? []).filter(isLocal)
  const where = (m: ModelProvider) => {
    if (m.source === 'deployment') return clustersRead.data?.find((c) => c.id === m.clusterId)?.name ?? m.name
    return 'on your mesh'
  }
  const called = (m: ModelProvider) => {
    if (!traffic.data) return null
    const bucket = trafficOf(traffic.data, m.id)
    return <div data-testid="model-traffic">{bucket ? trafficSaid(bucket, now()) : 'not called since Koala\'s server started'}</div>
  }
  return (
    <>
      {unread && <ReadFailed unread={unread} />}
      {trafficUnread && <ReadFailed unread={trafficUnread} />}
      {!nothingRead(unread) && modelsRead.data && local.length === 0 && <p className={quiet}>Nothing is running yet. Run a model, or connect a machine on your mesh.</p>}
      {local.length > 0 && (
        <Rows label="Running on your machines">
          {local.map((m) => {
            const name = deployedModelName(m)
            return (
              <Row
                key={m.id}
                title={name}
                lead={<State tone={m.chatProblem ? 'warn' : 'good'}>{m.chatProblem ? 'cannot chat' : 'running'}</State>}
                detail={(
                  <>
                    <div>{[m.sourceLabel, where(m), formatContext(m.contextTokens)].filter(Boolean).join(' · ')}</div>
                    {called(m)}
                    {m.chatProblem && <div className="text-amber-300">{m.chatProblem}</div>}
                  </>
                )}
              >
                <Button small disabled={!!m.chatProblem || makeDefault.isPending} onClick={() => makeDefault.mutate(m.id)} label={`Make ${name} the default`}>Make default</Button>
                <ButtonLink small href={m.source === 'deployment' ? appHash(m.id) : settingsHash('connections')} label={`Manage ${name}`}>Manage</ButtonLink>
              </Row>
            )
          })}
        </Rows>
      )}
      {makeDefault.isError && <p className="text-xs text-rose-300" role="alert">{errorMessage(makeDefault.error)}</p>}
    </>
  )
}

function MachineDownloads({ device, cluster }: { device: Pick<LocalAgentDevice, 'id' | 'name' | 'online'>; cluster: Cluster | undefined }) {
  const read = useQuery({ queryKey: localAgentKeys.models(device.id), queryFn: () => listMachineModels(device.id), enabled: device.online })
  const removal = useModelRemoval(device.id)
  const unread = unreadOf({ [`downloaded models on ${device.name}`]: read })
  const kept = device.online ? read.data?.models ?? [] : []
  const idle = kept.filter((model) => model.usedBy.length === 0)
  const runs = cluster !== undefined && vendorsOf(cluster).length > 0
  return (
    <div className="border-t border-[var(--bark-700)] pt-3 first:border-t-0 first:pt-0">
      <a href={machineHash(device.id, 'models')} className="text-xs font-semibold text-slate-300 hover:underline">{device.name}</a>
      {!device.online && <p className={quiet}>The machine&rsquo;s agent is offline, so the models it keeps cannot be read.</p>}
      {device.online && read.isPending && <p role="status" className={quiet}>Reading its model cache…</p>}
      {device.online && unread && <ReadFailed unread={unread} />}
      {device.online && read.data && kept.length === 0 && <p className={quiet}>No downloaded models on this machine.</p>}
      {device.online && read.data && kept.length > 0 && idle.length === 0 && <p className={quiet}>Every model downloaded on this machine is used by an app.</p>}
      {removal.failed && <p role="alert" className="text-xs text-rose-300">{removal.failed}</p>}
      {idle.length > 0 && (
        <Rows label={`Downloaded on ${device.name}, not running`}>
          {idle.map((model) => (
            <Row
              key={`${model.cache}/${model.folder}`}
              title={model.folder}
              detail={(
                <>
                  <div>{[device.name, bytes(model.sizeBytes), ...(model.complete ? [] : ['partial'])].join(' · ')}</div>
                  <ModelRemovalAsked device={device} model={model} removal={removal} />
                </>
              )}
            >
              {runs && <ButtonLink small href={runModelHash(cluster.id)} label={`Run ${model.folder}`}>Run</ButtonLink>}
              <Button small look="danger" disabled={removal.pending} onClick={() => removal.ask(model)} label={`Remove ${model.folder}`}>Remove</Button>
            </Row>
          ))}
        </Rows>
      )}
    </div>
  )
}

export function DownloadedOnMachines() {
  useMachineModelsLive()
  const devices = useLocalAgentDevices()
  const clustersRead = useQuery({ queryKey: clusterKeys.list(), queryFn: listClusters })
  const unread = unreadOf({ machines: devices, clusters: clustersRead })
  const machines = devices.data ?? []
  return (
    <div className="space-y-3">
      <p className={quiet}>Weights kept on a machine that no app uses, ready to run again without downloading.</p>
      {unread && <ReadFailed unread={unread} />}
      {devices.data && machines.length === 0 && <p className={quiet}>You have no machines yet, so nothing is downloaded.</p>}
      {machines.map((device) => <MachineDownloads key={device.id} device={device} cluster={clustersRead.data?.find((one) => one.machineId === device.id)} />)}
    </div>
  )
}
