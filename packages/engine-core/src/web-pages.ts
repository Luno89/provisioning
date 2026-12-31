import { apiPath } from './url-path.js';

export const HOME_PAGE = '/home';

export const KOALA_PAGE = '/settings/koala';

export const ROOT_HEALTH_PAGE = '/monitoring';

export const healthPage = (kind: 'app' | 'cluster', id: string): string => (kind === 'app' ? apiPath`/apps/${id}` : apiPath`/machines/${id}/details`);
