import { useState } from 'react'
import NewTreeDialog from './NewTreeDialog.js'
import { NewProjectDialog } from './NewProjectDialog.js'
import { ProjectList } from './ProjectList.js'
import { ProjectDeletions } from './ProjectDeletions.js'
import { DeletedProjects } from './DeletedProjects.js'
import { useCan } from '../../platform'

interface Cluster {
  id: string
  name: string
}

export function Projects({ clusters, onOpen }: {
  clusters: Cluster[]
  onOpen: (id: string) => void
}) {
  const uses = useCan()('use')
  const [showNewTree, setShowNewTree] = useState(false)
  const [showNewProject, setShowNewProject] = useState(false)

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="px-3 pt-3 empty:hidden"><ProjectDeletions /></div>
      <ProjectList
        onOpen={onOpen}
        {...(uses ? { making: { onNewTree: () => setShowNewTree(true), onNewProject: () => setShowNewProject(true) } } : {})}
      />
      {uses && <DeletedProjects onOpenProject={onOpen} />}

      {showNewTree && (
        <NewTreeDialog
          onClose={() => setShowNewTree(false)}
          onCreated={(id) => { setShowNewTree(false); if (id) onOpen(id) }}
        />
      )}

      {showNewProject && (
        <NewProjectDialog
          clusters={clusters}
          onClose={() => setShowNewProject(false)}
          onCreated={(id) => { setShowNewProject(false); onOpen(id) }}
        />
      )}
    </div>
  )
}

export default Projects
