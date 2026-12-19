import { apiPath, nestedPath } from '@koala/engine-core/url-path';
import { api } from './api.js';

export const openItem = (id: string) => api.get(`/items/${id}`);
export const discardItem = (id: string) => api.post(apiPath`/items/${id}/discard`, {});
export const acceptItem = (id: string) => api.post(apiPath`/items/${nestedPath(id)}/accept`, {});
export const itemNotes = (id: string) => api.get(apiPath`/items/${id}/notes`);
export const nowhere = () => api.get(apiPath`/nowhere`);
