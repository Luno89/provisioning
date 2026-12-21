export function getVolumeDescription(volume: string): string {
  if (volume.startsWith('/')) return `Mounted at ${volume}`;
  switch (volume) {
    case 'db':
      return 'Persistent storage for database engines (PostgreSQL, MariaDB, MySQL).';
    case 'web':
      return 'Persistent storage for web assets and public uploads.';
    case 'library':
      return 'The photo and video library.';
    case 'metadata':
      return 'Application metadata and cache database storage, mounted at /metadata.';
    case 'config':
      return 'Configuration files and server settings, mounted at /config.';
    case 'server':
      return 'Prometheus metric storage and TSDB records.';
    default:
      return 'Persistent storage volume.';
  }
}

export function refusedResizeText(refused: { asked: Record<string, string>; why: string }): string {
  const asked = Object.entries(refused.asked).map(([volume, size]) => `${volume} to ${size}`).join(', ')
  return `Growing ${asked} was refused: ${refused.why}`
}

export function sizesTyped(inputs: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(inputs).filter(([, size]) => size.trim() !== ''));
}
