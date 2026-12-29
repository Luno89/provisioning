import { findLinkedProject } from './lib/tree-project-link.js'

export interface ProjectListTree {
  id: string
  name: string
  branchCount?: number
  projectIds?: string[]
  createdAt?: string
}

export interface ProjectListProject {
  id: string
  name: string
  giteaOwner?: string
  giteaRepo?: string
  status?: string
  reason?: string
  autoDeployOnBuild?: boolean
  executionTarget?: { kind: 'k8s' } | { kind: 'local-device'; deviceId: string; path?: string }
  executionApproval?: 'plan' | 'auto'
  can?: readonly ProjectAction[]
}

/*
 * ── DUPLICATED, KNOWINGLY ──
 * Mirrors `PROJECT_ACTIONS` in `apps/backend/src/platform/lib/permissions.ts`, which is the authority: the server decides each
 * one for the person through the project's roles and sends the answers as `can`. `api/projects.integration.test.ts` holds the
 * two equal.
 */
export const PROJECT_ACTIONS = ['see', 'message', 'ask', 'propose', 'work', 'see-builds', 'approve-designs', 'build', 'promote', 'see-secrets', 'see-env', 'change', 'invite'] as const

export type ProjectAction = typeof PROJECT_ACTIONS[number]

export interface ProjectRow {
  id: string
  name: string
  tree?: ProjectListTree
  project?: ProjectListProject
}

export const NO_REPOSITORY = 'This project has no repository, so Koala builds and releases nothing for it.'

interface RepositoryFields {
  giteaRepo?: string | undefined
  executionTarget?: ProjectListProject['executionTarget'] | undefined
}

export const hasRepository = (project: RepositoryFields): boolean => Boolean(project.giteaRepo)

export const holdsFiles = (project: RepositoryFields): boolean => hasRepository(project) || project.executionTarget?.kind === 'local-device'

export function joinProjectRows(trees: ProjectListTree[], projects: ProjectListProject[]): ProjectRow[] {
  const claimed = new Set<string>()
  const rows: ProjectRow[] = []
  for (const tree of trees) {
    const project = findLinkedProject(tree, projects)
    if (project && claimed.has(project.id)) continue
    if (project) claimed.add(project.id)
    rows.push({ id: tree.id, name: project?.name ?? tree.name, tree, ...(project ? { project } : {}) })
  }
  for (const project of projects) {
    if (!claimed.has(project.id)) rows.push({ id: project.id, name: project.name, project })
  }
  return rows
}
