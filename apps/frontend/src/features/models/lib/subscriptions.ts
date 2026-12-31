import type { LocalAgentDevice } from '../../machines'

export interface SubscriptionRow {
  key: string
  title: string
  machineId: string
  machineName: string
  tone: 'good' | 'warn' | 'off'
  detail: string
  needsSignIn: boolean
}

type Agent = LocalAgentDevice['agents'][number]

const modelsSaid = (agent: Agent): string[] => {
  const count = agent.models?.length ?? 0
  return count > 0 ? [`${count} model${count === 1 ? '' : 's'}`] : []
}

function rowOf(device: LocalAgentDevice, agent: Agent): SubscriptionRow {
  const needsSignIn = agent.state === 'ready' && Boolean(agent.noSession) && Boolean(agent.signIn?.length) && !device.agentSignIns[agent.id]
  const said = (): Pick<SubscriptionRow, 'tone' | 'detail'> => {
    if (agent.state !== 'ready') return { tone: 'warn', detail: `on ${device.name} · not ready: ${agent.reason ?? agent.state}` }
    if (needsSignIn) return { tone: 'warn', detail: `on ${device.name} · not signed in, so it runs nothing` }
    if (!device.online) return { tone: 'off', detail: [`on ${device.name}, which is offline`, ...modelsSaid(agent)].join(' · ') }
    return { tone: 'good', detail: [`ready on ${device.name}`, ...modelsSaid(agent)].join(' · ') }
  }
  return { key: `${device.id}/${agent.id}`, title: agent.name ?? agent.title, machineId: device.id, machineName: device.name, needsSignIn, ...said() }
}

export const subscriptionRows = (devices: readonly LocalAgentDevice[]): SubscriptionRow[] =>
  devices.flatMap((device) => device.agents.map((agent) => rowOf(device, agent)))
