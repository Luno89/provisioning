import type { Setup } from '../../tests/tiers/projects.js';

export const OPTIONAL_SETUPS: Record<string, Setup> = {
  k3s: { globalSetup: './vitest.k3s-setup.ts', setupFiles: ['./vitest.k3s-check.ts'], clusters: true },
  'private-clusters': { globalSetup: './vitest.private-clusters-setup.ts' },
  minio: { globalSetup: './vitest.minio-setup.ts' },
  mail: { globalSetup: './vitest.mail-setup.ts' },
  caddy: { globalSetup: './vitest.caddy-setup.ts' },
  mesh: { globalSetup: './vitest.mesh-setup.ts' },
};

export const CONTAINER_SETUPS: Record<string, Setup> = {
  ...OPTIONAL_SETUPS,
  'root-base': { globalSetup: '../../tests/root-steps/root-base-setup.ts' },
};

export const COMPONENT_SETUPS: Record<string, Setup> = {
  'repo-graphs': { globalSetup: '../../tests/coupling/graph-setup.ts' },
};
