import type { Reachable } from '../../platform/index.js';

export const COLLABORATOR_REACHES: readonly Reachable[] = [
  { path: '/auth', under: true },
  { method: 'GET', path: '/identity/instance' },
  { method: 'GET', path: '/projects' },
  { method: 'GET', path: '/projects/:id/runs' },
  { method: 'GET', path: '/projects/:id/channel' },
  { method: 'GET', path: '/projects/:id/files' },
  { method: 'GET', path: '/projects/:id/files/content' },
  { method: 'GET', path: '/files/projects/:id/list' },
  { method: 'GET', path: '/files/projects/:id/search' },
  { method: 'GET', path: '/files/projects/:id/content' },
  { method: 'PUT', path: '/files/projects/:id/content' },
  { method: 'GET', path: '/trees' },
  { method: 'GET', path: '/branches' },
  { method: 'GET', path: '/leaves' },
  { method: 'GET', path: '/conversations/:id' },
  { method: 'POST', path: '/conversations/:id/messages' },
];
