import type { Reachable } from '../../platform/index.js';

export const CLI_REACHES_AT_ROOT: readonly Reachable[] = [
  { method: 'GET', path: '/instances/mine' },
  { method: 'GET', path: '/people/projects' },
  { method: 'GET', path: '/my-machines' },
];

export const BROWSER_ONLY_AT_ROOT = 'the CLI cannot do that at root; do it in your browser, signed in to root';
