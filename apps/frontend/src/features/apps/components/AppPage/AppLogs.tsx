import { useEffect, useRef, useState } from 'react'
import { useLogSocket } from '../../../platform'
import { AnsiText } from '../../../../shared/components/AnsiText'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { followedLog } from '../../../../shared/lib/followed-log'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread'
import { useDeploymentPods, useDiagnostics, useInitialLogs } from '../../api/deployments'

const LOGS = [
  { id: 'setup', label: 'Setting up' },
  { id: 'own', label: 'The app\'s own log' },
  { id: 'checks', label: 'Checks Koala ran' },
] as const

type Log = (typeof LOGS)[number]['id']

const PANE = 'relative min-h-[320px] max-h-[70vh] overflow-y-auto rounded-[10px] border border-[var(--bark-600)] bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-blue-100/90'

function SettingUp({ id }: { id: string }) {
  const end = useRef<HTMLDivElement | null>(null)
  const [heard, setHeard] = useState('')
  const read = useInitialLogs({ type: 'app', id }, true)
  const unread = unreadOf({ 'provisioning logs': read })
  useLogSocket({ room: id, onChunk: (chunk) => setHeard((before) => before + chunk), onReconnect: () => setHeard('') })
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }) }, [heard, read.data])
  return (
    <div className={`${PANE} whitespace-pre-wrap`}>
      {unread && <ReadFailed unread={unread} />}
      {nothingRead(unread) ? null : <AnsiText text={followedLog(read.data?.content ?? '', heard) || 'Loading flow...'} />}
      <div ref={end} />
    </div>
  )
}

function OwnLog({ id }: { id: string }) {
  const end = useRef<HTMLDivElement | null>(null)
  const { pods, namespace, checkedAt, unread } = useDeploymentPods(id, true)
  const [picked, setPicked] = useState<string | null>(null)
  const [lines, setLines] = useState('')
  const [lastAt, setLastAt] = useState<number | null>(null)
  const names = pods.map((pod) => pod?.metadata?.name).filter((name): name is string => Boolean(name))
  const following = picked !== null && names.includes(picked) ? picked : names[0] ?? null
  const [followed, setFollowed] = useState(following)
  if (followed !== following) {
    setFollowed(following)
    setLines('')
    setLastAt(null)
  }
  const tailing = following !== null && Boolean(namespace)
  useLogSocket({
    room: tailing ? id : null,
    event: 'kube-log',
    join: tailing ? { emit: 'tail-pod', payload: { resourceId: id, podName: following, namespace } } : undefined,
    onChunk: (chunk) => { setLines((before) => before + chunk); setLastAt(Date.now()) },
    onReconnect: () => { setLines(''); setLastAt(null) },
  })
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }) }, [lines])

  return (
    <div className="flex gap-4 max-[760px]:flex-col">
      <div className="w-64 flex-none rounded-[10px] border border-[var(--bark-600)] bg-[var(--bark-800)] p-3 max-[760px]:w-full">
        <div className="mb-3 flex items-center justify-between">
          <h3 id="app-parts-running" className="text-xs font-semibold uppercase tracking-wider text-slate-400">Parts running</h3>
          {checkedAt ? <span className="text-[10px] text-slate-500" title="Last time the list was read">checked {new Date(checkedAt).toLocaleTimeString()}</span> : null}
        </div>
        {unread && <ReadFailed unread={unread} />}
        {nothingRead(unread) ? null : pods.length === 0 ? <p className="py-4 text-center text-[11px] italic text-slate-500">No pods detected.</p> : (
          <ul aria-labelledby="app-parts-running" className="flex flex-col gap-2">
            {pods.map((pod, index) => {
              const name = pod?.metadata?.name
              return (
                <li key={name ?? `pod-${index}`}>
                  <button
                    type="button"
                    aria-pressed={name !== undefined && name === following}
                    onClick={() => setPicked(name ?? null)}
                    className={`w-full cursor-pointer rounded-lg border p-2.5 text-left text-xs ${name === following ? 'border-[var(--leaf-light)] bg-[var(--bark-700)] text-white' : 'border-[var(--bark-600)] text-slate-400 hover:text-slate-200'}`}
                  >
                    <div className="truncate font-semibold">{name || 'Unknown'}</div>
                    <div className="mt-1 flex items-center gap-1.5 opacity-80"><span className={`h-1.5 w-1.5 rounded-full ${pod?.status?.phase === 'Running' ? 'bg-emerald-400' : 'bg-amber-400'}`} aria-hidden="true" />{pod?.status?.phase || 'Pending'}</div>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className={`${PANE} min-w-0 flex-1 whitespace-pre-wrap`}>
        {following && (
          <div className="sticky top-0 float-right mb-2 ml-4 rounded-lg border border-slate-800 bg-slate-950/90 px-2 py-1 text-[9px] text-slate-500" title="Last time a new log line arrived">
            {lastAt ? `last log ${new Date(lastAt).toLocaleTimeString()}` : 'waiting for logs...'}
          </div>
        )}
        {following ? <AnsiText text={lines || 'Connected...'} /> : 'Pick a part to follow its log.'}
        <div ref={end} />
      </div>
    </div>
  )
}

function Checks({ id }: { id: string }) {
  const read = useDiagnostics(id, true)
  const unread = unreadOf({ diagnostics: read })
  return (
    <div className={`${PANE} overflow-x-auto whitespace-pre`}>
      {unread && <ReadFailed unread={unread} />}
      {nothingRead(unread) ? null : <AnsiText text={read.data?.content || 'Scanning cluster for errors...'} />}
    </div>
  )
}

export function AppLogs({ deploymentId }: { deploymentId: string }) {
  const [log, setLog] = useState<Log>('setup')
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Which log" className="flex flex-wrap gap-1.5">
        {LOGS.map((one) => (
          <button
            key={one.id}
            type="button"
            aria-pressed={one.id === log}
            onClick={() => setLog(one.id)}
            className={`cursor-pointer rounded-full border px-3 py-1 text-xs ${one.id === log ? 'border-[var(--leaf-light)] bg-[var(--bark-700)] text-white' : 'border-[var(--bark-600)] text-slate-400 hover:text-slate-200'}`}
          >
            {one.label}
          </button>
        ))}
      </div>
      {log === 'setup' && <SettingUp id={deploymentId} />}
      {log === 'own' && <OwnLog id={deploymentId} />}
      {log === 'checks' && <Checks id={deploymentId} />}
    </div>
  )
}
