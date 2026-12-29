export type PackageFamily = 'apt' | 'dnf' | 'none';

const APT_IDS = new Set(['debian', 'ubuntu']);
const DNF_IDS = new Set(['fedora', 'rhel', 'centos', 'rocky', 'almalinux', 'amzn']);

export function packageFamilyOf(osRelease: string | undefined): PackageFamily {
  if (osRelease === undefined) return 'none';
  const field = (name: string): string => osRelease.match(new RegExp(`^${name}=(.*)$`, 'm'))?.[1]?.replace(/^["']|["']$/g, '') ?? '';
  const ids = `${field('ID')} ${field('ID_LIKE')}`.split(/\s+/).filter(Boolean);
  if (ids.some((id) => APT_IDS.has(id))) return 'apt';
  if (ids.some((id) => DNF_IDS.has(id))) return 'dnf';
  return 'none';
}
