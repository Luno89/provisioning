import { PROJECT_ASKS, projectActionsOf, projectResource, type Principal, type ProjectAction } from '../../platform/lib/permissions.js';
import type { ProjectMetadata } from '../../platform/index.js';
import type { ProjectStatusResult } from './project-status.js';

type Declared<T> = keyof { [K in keyof T as string extends K ? never : K]: T[K] };

const FIELD_SEEN_WITH: Readonly<Record<Declared<ProjectMetadata>, ProjectAction | 'nobody'>> = {
  id: 'see',
  name: 'see',
  giteaOwner: 'see',
  giteaRepo: 'see',
  usesPoints: 'see',
  autoDeployOnBuild: PROJECT_ASKS.readBuilds,
  ownerId: 'change',
  targetClusterId: 'change',
  language: 'change',
  appType: 'change',
  deployEnv: 'change',
  needs: 'change',
  lastBuildStatus: 'change',
  requiredSecrets: 'change',
  removal: 'change',
  releaseName: 'change',
  release: 'change',
  channelId: 'change',
  roles: 'change',
  createdAt: 'change',
  executionTarget: 'change',
  executionApproval: 'change',
  webhookSecretEnc: 'nobody',
  infisicalReaderEnc: 'nobody',
};

export type ProjectView = Pick<ProjectMetadata, 'id' | 'name'> & Partial<ProjectMetadata> & Partial<ProjectStatusResult> & { can: ProjectAction[] };

export function projectView(project: ProjectMetadata, principal: Principal, builds?: ProjectStatusResult): ProjectView {
  const can = projectActionsOf(principal, projectResource(project));
  const seen = Object.entries(FIELD_SEEN_WITH).filter(([field, action]) => action !== 'nobody' && can.includes(action) && project[field] !== undefined);
  return {
    ...Object.fromEntries(seen.map(([field]) => [field, project[field]])),
    id: project.id,
    name: project.name,
    ...(builds && can.includes(PROJECT_ASKS.readBuilds) ? builds : {}),
    can,
  };
}
