import type { ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { pauseBench, pauseKeeper, runningKeys } from '../api/running'
import { errorMessage } from '../../../api/client'
import { useRunning } from '../hooks/useRunning'
import { BenchSchedule, evalKeys } from '../../checks'
import { Button } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'

function Work({ title, what, explain, paused, waiting, busy, onChange, children }: { title: string; what: string; explain: string; paused: boolean; waiting?: string | undefined; busy: boolean; onChange: (paused: boolean) => void; children?: ReactNode }) {
  return (
    <Row
      title={title}
      detail={(
        <>
          <p>{paused ? 'Paused.' : waiting ? 'Waits for a model.' : 'Running.'} {explain}</p>
          {!paused && waiting && <p className="mt-1 text-amber-300">{waiting}</p>}
          {children && <div className="mt-2">{children}</div>}
        </>
      )}
    >
      <Button small disabled={busy} onClick={() => onChange(!paused)} label={`${paused ? 'Resume' : 'Pause'} ${what}`}>{paused ? 'Resume' : 'Pause'}</Button>
    </Row>
  )
}

export function RunsOnItsOwn() {
  const qc = useQueryClient()
  const { data, unread } = useRunning({ enabled: true })
  const refresh = () => void qc.invalidateQueries({ queryKey: runningKeys.view() })
  const bench = useMutation({ mutationFn: pauseBench, onSuccess: () => { refresh(); void qc.invalidateQueries({ queryKey: evalKeys.bench }) } })
  const keeper = useMutation({ mutationFn: pauseKeeper, onSuccess: refresh })
  const benchRunning = data?.items.some((item) => item.kind === 'bench')

  return (
    <Card title="Runs on its own">
      {unread && <ReadFailed unread={unread} />}
      {!data && !unread && <p className="text-sm text-slate-400">Reading what runs on its own…</p>}
      {data && (
        <Rows label="Runs on its own">
          <Work
            title="Checks"
            what="the checks"
            explain={`Koala runs your checks on its own when the model is idle, and after an agent changes. Paused, it starts nothing new.${!data.bench.paused && benchRunning ? ' A run of the checks is going now; cancel it where Koala lists what is running to stop it too.' : ''}`}
            paused={data.bench.paused}
            waiting={data.bench.waitsForModel ? `It starts no checks until one is there. ${data.bench.waitsForModel}` : undefined}
            busy={bench.isPending}
            onChange={(paused) => bench.mutate(paused)}
          >
            <BenchSchedule />
          </Work>
          <Work
            title="Memory keeping"
            what="memory keeping"
            explain={`Reads conversations once they go quiet, settled stories and runs that failed, and keeps what is worth remembering. Paused, it holds them in order and reads them all when resumed.${data.keeper.held ? ` ${data.keeper.held} ${data.keeper.held === 1 ? 'is' : 'are'} held now.` : ''}`}
            paused={data.keeper.paused}
            waiting={data.keeper.waitsForModel ? `It holds ${data.keeper.held} to read, in order, and reads them once a model is there. ${data.keeper.waitsForModel}` : undefined}
            busy={keeper.isPending}
            onChange={(paused) => keeper.mutate(paused)}
          />
        </Rows>
      )}
      {bench.isError && <p className="text-xs text-rose-400">{errorMessage(bench.error)}</p>}
      {keeper.isError && <p className="text-xs text-rose-400">{errorMessage(keeper.error)}</p>}
    </Card>
  )
}
