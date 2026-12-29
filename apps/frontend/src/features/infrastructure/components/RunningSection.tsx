import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Hand } from 'lucide-react'
import { cancelRunning, runningKeys, type RunningItem } from '../api/running'
import { errorMessage } from '../../../api/client'
import { ago } from '../../projects'
import { useRunning } from '../hooks/useRunning'
import { hashFor } from '../lib/opens'
import { formatHash } from '../../platform'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import { waitingText } from '../shared'

function Running({ item }: { item: RunningItem }) {
  const qc = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const cancel = useMutation({
    mutationFn: () => cancelRunning(item.workflowId),
    onSuccess: () => { setConfirming(false); void qc.invalidateQueries({ queryKey: runningKeys.view() }) },
  })
  const stoppable = item.cancel.via !== 'none'

  return (
    <Row
      title={item.title}
      detail={(
        <div data-testid="running-item">
          <span>started {ago(item.since)}</span>
          {item.asking?.length || item.waitsFor?.length ? <span className="ml-2 inline-flex items-center gap-1 text-amber-300"><Hand size={10} /> {waitingText(item)}</span> : null}
          {!stoppable && 'why' in item.cancel && <p>It cannot be stopped: {item.cancel.why}.</p>}
          {confirming && (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="text-slate-300">Stop it? It ends what it is doing and stops; whatever it had not finished is left for later.</span>
              <Button small look="danger" disabled={cancel.isPending} onClick={() => cancel.mutate()}>Yes, stop it</Button>
              <Button small onClick={() => setConfirming(false)}>Keep it running</Button>
            </div>
          )}
          {cancel.isSuccess && <p>Stopping: it runs its own ending, then goes from this list.</p>}
          {cancel.isError && <p className="text-rose-400">{errorMessage(cancel.error)}</p>}
        </div>
      )}
    >
      <ButtonLink small href={hashFor(item.opens)} label={`Follow ${item.title}`}>Follow</ButtonLink>
      {stoppable && !confirming && <Button small onClick={() => setConfirming(true)} label={`Stop ${item.title}`}>Stop</Button>}
    </Row>
  )
}

export default function RunningSection({ quietWhenIdle = false }: { quietWhenIdle?: boolean }) {
  const { data, unread } = useRunning({ enabled: true })
  if (quietWhenIdle && !unread && !data?.items.length) return null

  return (
    <Card
      title={`Running now${data?.items.length ? ` · ${data.items.length}` : ''}`}
      action={<a href={formatHash('activity')} className="text-xs text-slate-400 underline underline-offset-2 hover:text-slate-200">Everything that ran</a>}
    >
      {unread && <ReadFailed unread={unread} />}
      {!data && !unread && <p role="status" className="text-sm text-slate-400">Reading what runs…</p>}
      {data && data.items.length === 0 && <p className="text-sm text-slate-400">Nothing is running.</p>}
      {data && data.items.length > 0 && <Rows label="Running now">{data.items.map((item) => <Running key={item.workflowId} item={item} />)}</Rows>}
      <p className="mt-2 text-[11px] text-slate-500">The checks and memory keeping are paused and resumed on <a href={formatHash('agents')} className="text-slate-300 underline">Agents</a>, under Runs on its own.</p>
    </Card>
  )
}
