import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { appHash, appState, type Deployment } from '../../apps'
import { ClusterPage } from '../../infrastructure'
import { runModelHash, settingsHash } from '../../platform'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import ConfirmDelete from '../../../shared/components/ConfirmDelete'
import { PageHeader } from '../../../shared/components/PageHeader'
import { Row, Rows } from '../../../shared/components/Rows'
import { State } from '../../../shared/components/State'
import { Tabs } from '../../../shared/components/Tabs'
import { deleteLocalAgentDevice, localAgentKeys, useMachineModelsLive, type LocalAgentDevice } from '../api'
import { MACHINE_TABS, type MachineTab } from '../lib/machine-address'
import { onlineSaid, type MachineCard, type Measured } from '../lib/machine-cards'
import MachineAgents from './MachineAgents'
import MachineModels from './MachineModels'
import { MachineNow } from './MachineNow'

const quiet = 'text-sm text-slate-400'

function RunningHere({ machine, deployments }: { machine: MachineCard; deployments: Deployment[] }) {
  const apps = machine.cluster ? deployments.filter((app) => app.clusterId === machine.cluster?.id) : []
  if (apps.length === 0 && !machine.own) return <p className={quiet}>None of your apps run here.</p>
  return (
    <Rows label="Running here">
      {apps.map((app) => {
        const state = appState(app.status)
        return (
          <Row key={app.id} title={app.name} detail="app" lead={<State tone={state.tone}>{state.word}</State>}>
            <ButtonLink small href={appHash(app.id)} label={`Open ${app.name}`}>Open</ButtonLink>
          </Row>
        )
      })}
      {machine.own && (
        <Row title="Koala itself" detail="this Koala runs here">
          <ButtonLink small href={settingsHash('koala')} label="Open this Koala's settings">Open</ButtonLink>
        </Row>
      )}
    </Rows>
  )
}

function Removal({ device, onRemoved, onKeep }: { device: LocalAgentDevice; onRemoved: () => void; onKeep: () => void }) {
  const queries = useQueryClient()
  const remove = useMutation({
    mutationFn: () => deleteLocalAgentDevice(device.id),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: localAgentKeys.list() })
      onRemoved()
    },
  })
  return (
    <div className="mb-4 space-y-2">
      <ConfirmDelete
        prompt={`Remove ${device.name}? Its token stops working, it leaves the private network, the agent on it stops and deletes its token, and the project it was added with goes. Files in ${device.rootDir} stay on the machine.`}
        confirmLabel="Remove machine"
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onCancel={onKeep}
      />
      {remove.isError && <p role="alert" className="text-xs text-rose-300">{errorMessage(remove.error) || 'Could not remove the machine.'}</p>}
    </div>
  )
}

export interface MachinePageProps {
  machine: MachineCard
  measured: Measured
  deployments: Deployment[]
  tab: MachineTab
  onTab: (tab: MachineTab) => void
  onBack: () => void
}

export function MachinePage({ machine, measured, deployments, tab, onTab, onBack }: MachinePageProps) {
  useMachineModelsLive()
  const [removing, setRemoving] = useState(false)
  const { device, cluster } = machine
  const about = device
    ? [onlineSaid(device), machine.own ? 'this Koala runs here' : undefined, `Koala may work in ${device.rootDir}`].filter(Boolean).join(' · ')
    : 'Its machine is not among your machines.'
  return (
    <>
      <PageHeader
        title={machine.name}
        about={about}
        back={{ label: 'Machines', onBack }}
        action={device && <Button look="danger" onClick={() => setRemoving(true)}>Remove machine…</Button>}
      />
      {device && removing && <Removal device={device} onRemoved={onBack} onKeep={() => setRemoving(false)} />}
      <Tabs label={machine.name} tabs={MACHINE_TABS} current={tab} onChoose={onTab} />
      {tab === 'overview' && (
        <div className="grid grid-cols-2 gap-3 max-[760px]:grid-cols-1">
          <Card title="Now"><MachineNow machine={machine} measured={measured} /></Card>
          <Card title="Running here"><RunningHere machine={machine} deployments={deployments} /></Card>
        </div>
      )}
      {tab === 'agents' && (device
        ? <Card><MachineAgents device={device} /></Card>
        : <p className={quiet}>Its machine is not among your machines, so its coding agents cannot be read.</p>)}
      {tab === 'models' && (device
        ? (
          <Card>
            {cluster && <div className="mb-2 flex justify-end"><ButtonLink small href={runModelHash(cluster.id)}>Run a model</ButtonLink></div>}
            <MachineModels device={device} />
          </Card>
        )
        : <p className={quiet}>Its machine is not among your machines, so its downloaded models cannot be read.</p>)}
      {tab === 'details' && (cluster
        ? <ClusterPage clusterId={cluster.id} />
        : <p className={quiet}>{machine.name} has reported no cluster yet, so there is nothing on it to show.</p>)}
    </>
  )
}
