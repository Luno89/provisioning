import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { Button } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import { PageHeader } from '../../../shared/components/PageHeader'
import { unreadOf } from '../../../shared/lib/unread'
import type { Deployment } from '../../apps'
import { RunningSection, type Cluster } from '../../infrastructure'
import { listLocalAgentDevices, localAgentKeys, machineRows, type LocalAgentDevice } from '../../machines'
import { defaultModelKeys, firstModelStep, getDefaultModel, listModels, providerKeys, type ModelProvider } from '../../models'
import { FirstSteps } from './FirstSteps'
import { NeedsYou } from './NeedsYou'
import { AppsList, MachinesList, ProjectsList, RecentTalk, ThinksWith } from './ShortLists'

const settled = (read: { data: unknown; isError: boolean }): boolean => read.data !== undefined || read.isError

function AskKoala({ onAsk }: { onAsk: (text: string) => Promise<void> }) {
  const [text, setText] = useState('')
  const asking = useMutation({ mutationFn: onAsk })
  const ask = (event: FormEvent) => {
    event.preventDefault()
    const asked = text.trim()
    if (asked) asking.mutate(asked)
  }
  return (
    <Card>
      {asking.isError && <p role="alert" className="mb-2 text-xs text-rose-300">Koala could not be asked: {errorMessage(asking.error)}</p>}
      <form onSubmit={ask} className="flex items-center gap-2.5">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label="Ask Koala"
          placeholder="Ask Koala anything, or tell it what to build…"
          className="min-w-0 flex-1 rounded-[7px] border border-[var(--bark-600)] bg-[var(--bark-900)] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
        />
        <Button submit look="primary" disabled={asking.isPending}>Ask</Button>
      </form>
    </Card>
  )
}

export interface HomePageProps {
  deployments: readonly Deployment[]
  clusters: readonly Cluster[]
  appsRead: boolean
  onAsk: (text: string) => Promise<void>
}

export function HomePage({ deployments, clusters, appsRead, onAsk }: HomePageProps) {
  const models = useQuery<ModelProvider[]>({ queryKey: providerKeys.list(), queryFn: listModels })
  const setting = useQuery({ queryKey: defaultModelKeys.current(), queryFn: getDefaultModel })
  const machines = useQuery<LocalAgentDevice[]>({ queryKey: localAgentKeys.list(), queryFn: listLocalAgentDevices })
  const machinesUnread = unreadOf({ machines })
  const read = settled(setting) && settled(models) && settled(machines)
  const firstVisit = setting.data !== undefined && !setting.data.defaultModelId

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4" data-testid="home">
      <PageHeader title="Home" about="What needs you, what is running, and everything you have." />
      {!read && <p role="status" className="text-sm text-slate-400">Reading your Koala…</p>}
      {read && firstVisit && (
        <>
          <FirstSteps
            machines={machines.data}
            machinesUnread={machinesUnread}
            modelsThere={firstModelStep(models.data ?? [], null, machineRows(machines.data ?? [])) === 'choose'}
            modelsUnread={unreadOf({ models })}
          />
          <NeedsYou quietWhenNothing />
          <RunningSection quietWhenIdle />
        </>
      )}
      {read && !firstVisit && (
        <>
          <AskKoala onAsk={onAsk} />
          <NeedsYou />
          <RecentTalk />
          <RunningSection />
          <div className="grid grid-cols-2 gap-4 max-[760px]:grid-cols-1">
            <AppsList deployments={deployments} clusters={clusters} read={appsRead} />
            <ProjectsList />
            <MachinesList machines={machines.data} unread={machinesUnread} />
            <ThinksWith models={models} modelId={setting.data?.defaultModelId ?? undefined} unread={unreadOf({ 'default model': setting })} />
          </div>
        </>
      )}
    </div>
  )
}
