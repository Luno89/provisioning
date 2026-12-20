import { COLLABORATOR_ROLE, type ProjectMetadata } from '../../platform/index.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';

export const ANNS_SHOP: ProjectMetadata = { id: 'p-ann', name: 'Ann\'s shop', ownerId: 'ann', appType: 'gitapp', roles: [COLLABORATOR_ROLE], createdAt: 't' };

export const collaboratorOn = (...projects: NonNullable<HarnessUser['collaboratesOn']>[number][]): HarnessUser => ({ id: 'bo', email: 'bo@example.com', collaboratesOn: projects });
