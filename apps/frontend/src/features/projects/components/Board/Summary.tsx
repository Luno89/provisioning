import { Card } from '../../../../shared/components/Card'
import { progressLine, type Progress } from './board'
import { PointsSwitch, type CountedProject } from './Points'

const BOARD_VIEWS =['Board', 'Backlog', 'Epics'] as const

export type BoardView = typeof BOARD_VIEWS[number]

export function ProgressBar({ progress }: { progress: Progress }) {
  const percent = progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)
  return (
    <div role="progressbar" aria-label="Stories done" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-[var(--bark-900)]">
      <div className="h-full rounded-full bg-[var(--leaf)]" style={{ width: `${percent}%` }} />
    </div>
  )
}

export function BoardSummary({ progress, project, view, onView }: {
  progress: Progress
  project: CountedProject | undefined
  view: BoardView
  onView: (view: BoardView) => void
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="board-summary">
        <div>
          <p className="text-[13px] font-semibold text-slate-200">{progressLine(progress)}</p>
          <p className="text-[12px] text-slate-400">Koala works the backlog from the top</p>
        </div>
        <ProgressBar progress={progress} />
        {project?.usesPoints && <p className="text-[12px] text-slate-400">{progress.pointsDone} of {progress.points} points done</p>}
        {project && <PointsSwitch project={project} />}
        <div role="group" aria-label="View" className="flex overflow-hidden rounded-[7px] border border-[var(--bark-600)]">
          {BOARD_VIEWS.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === view}
              onClick={() => onView(name)}
              className={`cursor-pointer px-3 py-1 text-xs ${name === view ? 'bg-[var(--bark-600)] text-white' : 'text-slate-400 hover:text-slate-200'}`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
    </Card>
  )
}
