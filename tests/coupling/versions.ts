export const PINNED_BEHIND: Readonly<Record<string, readonly string[]>> = {
  mongodb: ['mongo'],
  'connect-mongo': ['mongo'],
  '@temporalio/client': ['temporal-cli', 'temporal-test-server', 'temporalio/server'],
  '@temporalio/worker': ['temporal-cli', 'temporal-test-server', 'temporalio/server'],
  '@temporalio/activity': ['temporal-cli', 'temporal-test-server', 'temporalio/server'],
  '@temporalio/proto': ['temporal-cli', 'temporal-test-server', 'temporalio/server'],
  minio: ['minio'],
  nodemailer: ['axllent/mailpit', 'ghcr.io/luno89/nowrinkles/mail'],
  'node:child_process': ['k3s', 'k3s-test-image', 'k3d', 'kubectl', 'helm', 'terraform', 'terraform-provider-kubernetes', 'terraform-provider-helm', 'docker-compose', 'docker'],
};

interface Pins { components: Array<{ name: string; version: string }> }

export function versionsOf(lock: string, pins: string): Record<string, string> {
  const packages = (JSON.parse(lock) as { packages?: Record<string, { version?: string }> }).packages ?? {};
  const found: Record<string, string> = {};
  for (const [key, entry] of Object.entries(packages)) {
    const name = key.startsWith('node_modules/') ? key.slice('node_modules/'.length) : undefined;
    if (name === undefined || name.includes('node_modules/') || entry.version === undefined) continue;
    found[name] = entry.version;
  }
  const pinned = new Map<string, string[]>();
  for (const pin of (JSON.parse(pins) as Pins).components) pinned.set(pin.name, [...(pinned.get(pin.name) ?? []), pin.version]);
  for (const [module, names] of Object.entries(PINNED_BEHIND)) {
    const behind = names.flatMap((name) => (pinned.get(name) ?? []).map((version) => `${name}@${version}`));
    if (behind.length === 0 || (found[module] === undefined && !module.startsWith('node:'))) continue;
    found[module] = [...(found[module] === undefined ? [] : [found[module]]), ...behind].join(' ');
  }
  return found;
}
