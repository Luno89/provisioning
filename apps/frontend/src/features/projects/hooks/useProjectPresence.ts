import { useEffect } from 'react'
import { followConnection, sayNow, useSocketEvent } from '../../platform'
import { PROJECT_LEFT, PROJECT_OPEN, TYPING, type TypingSaid } from '../api/presence'
import { useTypingStore } from '../stores/typing'

export function useProjectPresence(projectId: string | undefined): void {
  const heard = useTypingStore((state) => state.heard)
  useSocketEvent<TypingSaid>(TYPING, (said) => { if (said.projectId === projectId) heard(said.typing) })

  useEffect(() => {
    if (!projectId) return undefined
    const open = () => sayNow(PROJECT_OPEN, { projectId })
    const stop = followConnection({ connected: open, dropped: () => heard([]) })
    open()
    return () => {
      stop()
      sayNow(PROJECT_LEFT, {})
      heard([])
    }
  }, [projectId, heard])
}
