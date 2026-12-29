import { ProjectList } from './ProjectList.js'
import { ProjectDeletions } from './ProjectDeletions.js'
import { DeletedProjects } from './DeletedProjects.js'
import { useCan } from '../../platform'

export function Projects({ onOpen, onNew }: {
  onOpen: (id: string) => void
  onNew: () => void
}) {
  const uses = useCan()('use')

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="px-3 pt-3 empty:hidden"><ProjectDeletions /></div>
      <ProjectList onOpen={onOpen} onNew={uses ? onNew : undefined} />
      {uses && <DeletedProjects onOpenProject={onOpen} />}
    </div>
  )
}

export default Projects
