import { useMemo, type ReactNode } from 'react'
import { useProjectWork } from '../hooks/useProjectWork'
import { projectWorkSource, useWorkSource, WorkSourceContext } from '../lib/work-source'

export function ProjectWork({ treeId, projectId, children }: { treeId?: string | undefined; projectId?: string | undefined; children: ReactNode }) {
  const source = useWorkSource()
  const { project } = useProjectWork({ treeId, projectId })
  const onProject = useMemo(() => projectWorkSource(source, project), [source, project])
  return <WorkSourceContext.Provider value={onProject}>{children}</WorkSourceContext.Provider>
}
