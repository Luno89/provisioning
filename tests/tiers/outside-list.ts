import type { AllowedCall } from '../lib/outside-calls.js';
import type { Tier } from '../lib/timings.js';

export const REFUSED_IN: readonly Tier[] = ['unit', 'component', 'contract', 'dependency'];

const VM = 'qemu-system-x86_64';
const HARDENING = 'harden-host.sh installs its packages with dnf from AlmaLinux\'s mirrors and restic from its GitHub release, as it does on a new server';

export const ALLOWED_OUTSIDE: readonly AllowedCall[] = [
  { setupOf: 'container', program: 'node', host: 'repo.almalinux.org', why: 'the base image of root is held to what AlmaLinux publishes today, so the setup asks its repositories which revision they are at' },
  { test: 'tests/root-steps/packages.container.test.ts', program: VM, host: 'download.docker.com, rpm.nodesource.com, pkgs.tailscale.com, rpm.rancher.io', why: 'it proves packages.sh against the real package repositories a new server installs from' },
  { test: 'tests/root-steps/lab-network.container.test.ts', program: VM, host: 'mirrors.almalinux.org', why: 'the lab network needs systemd-resolved, which AlmaLinux does not install, from AlmaLinux\'s mirrors' },
  { test: 'tests/root-steps/harden-host.container.test.ts', program: VM, host: 'mirrors.almalinux.org, github.com', why: `${HARDENING}, and it runs the daily security update to its end` },
  { test: 'tests/root-steps/backup.container.test.ts', program: VM, host: 'mirrors.almalinux.org, github.com', why: HARDENING },
  { test: 'tests/root-steps/mongo.container.test.ts', program: VM, host: 'mirrors.almalinux.org, github.com, registry-1.docker.io', why: `${HARDENING}; its Docker still asks Docker Hub about Mongo's image, whose data comes from this computer's cache` },
  { test: 'tests/root-steps/root-watch.container.test.ts', program: VM, host: 'log.tailscale.com', why: 'the Tailscale that packages.sh installs on root sends its logs to Tailscale as it starts, as it does on a new server' },
  { test: 'apps/backend/src/infrastructure/services/mesh-isolation.container.test.ts', program: 'tailscaled', host: 'Tailscale\'s relay servers on port 80, log.tailscale.com', why: 'the real tailscaled looks for a captive portal through Tailscale\'s own relays, which only its control server could tell it not to; its logs are already off' },
  { test: 'tests/root-steps/k3s.container.test.ts', program: VM, host: 'raw.githubusercontent.com, log.tailscale.com', why: 'cluster.sh fetches k3s\'s own install script from its release, held to its pinned checksum, and root\'s Tailscale sends its logs as it starts' },
];
