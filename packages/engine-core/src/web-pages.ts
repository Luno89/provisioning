import { apiPath } from './url-path.js';

export const INFRASTRUCTURE_PAGE = '/infrastructure';

export const ROOT_HEALTH_PAGE = '/monitoring';

export const healthPage = (kind: 'app' | 'cluster', id: string): string => apiPath`/infrastructure/${kind}/${id}`;
