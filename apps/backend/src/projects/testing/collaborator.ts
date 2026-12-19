import type { ProjectMetadata } from '../../platform/index.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';

export const ANNS_SHOP = { id: 'p-ann', name: 'Ann\'s shop', ownerId: 'ann', appType: 'gitapp', createdAt: 't' } as ProjectMetadata;

export const collaboratorOn = (...projects: string[]): HarnessUser => ({ id: 'bo', email: 'bo@example.com', collaboratesOn: projects });
